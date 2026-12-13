// GET /.netlify/functions/music-resolve?url=...
// Turns a Spotify short link (spotify.link) into a full track URL and/or looks up title, artist and cover.
// 200 -> { url, title, artist, cover }   (url is always rebuilt from the ID; title/artist/cover may be "")
// 400 bad input | 422 cannot be resolved / unsupported | 429 rate limited | 502 upstream unreachable | 405 wrong method.
// Never 404 for a failed lookup: the page reads 404 as "this function is not installed" and disables the resolver for the session.
import type { Context } from "@netlify/functions"
import {
  ERR_TH, SHORT_HOSTS, TtlCache, channelToArtist, clean, clientKey, fail, fetchJson, log, ok, parseMusicUrl, pickImage,
  rateLimit, safeCover, spotifyConfigured, spotifyGet,
} from "../lib/music-common.mts"

const cache = new TtlCache(300)
const CACHE_MS = 60 * 60_000
const UA = "Mozilla/5.0 (compatible; AetheriaMusicResolver/1.0)"
const MAX_HOPS = 5
const BODY_LIMIT = 64 * 1024
const TOTAL_BUDGET_MS = 8000

// Hosts a short link is allowed to pass through. Anything else stops the chain (SSRF guard).
const HOP_HOSTS = new Set([...SHORT_HOSTS, "open.spotify.com"])

type TrackRef = { id: string } | { err: "unreachable" | "unresolved" }

const trackFromText = (s: string): string | null => {
  // also catches URL-encoded and JSON-escaped forms that interstitial pages sometimes use
  const t = s.replace(/\\\//g, "/").replace(/%2F/gi, "/").replace(/%3A/gi, ":")
  const m =
    t.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/([A-Za-z0-9]{22})(?![A-Za-z0-9])/) ||
    t.match(/spotify:track:([A-Za-z0-9]{22})(?![A-Za-z0-9])/)
  return m ? m[1] : null
}

async function readLimited(res: Response, limit: number): Promise<string> {
  if (!res.body) return ""
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let out = ""
  let n = 0
  try {
    while (n < limit) {
      const { done, value } = await reader.read()
      if (done) break
      n += value.byteLength
      out += dec.decode(value, { stream: true })
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
  }
  return out.slice(0, limit)
}

// Follow a Spotify short link manually, one hop at a time, validating every hop.
async function resolveShort(start: string): Promise<TrackRef> {
  const deadline = Date.now() + TOTAL_BUDGET_MS
  let cur: URL
  try {
    cur = new URL(start)
  } catch {
    return { err: "unresolved" }
  }
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const host = cur.hostname.toLowerCase()
    if (cur.protocol !== "https:" || cur.username || cur.password || cur.port || !HOP_HOSTS.has(host)) return { err: "unresolved" }
    if (host === "open.spotify.com") {
      const p = parseMusicUrl(cur.href)
      return "type" in p && p.type === "sp" ? { id: p.id } : { err: "unresolved" }
    }
    const left = deadline - Date.now()
    if (left < 500) return { err: "unreachable" }
    let res: Response
    try {
      res = await fetch(cur.href, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(Math.min(4000, left)),
      })
    } catch {
      return { err: "unreachable" }
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location")
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      if (!loc || loc.length > 2000) return { err: "unresolved" }
      const direct = trackFromText(loc.startsWith("spotify:") ? loc : "")
      if (direct) return { id: direct }
      try {
        cur = new URL(loc, cur)
      } catch {
        return { err: "unresolved" }
      }
      continue
    }
    if (res.status === 200) {
      const id = trackFromText(await readLimited(res, BODY_LIMIT))
      return id ? { id } : { err: "unresolved" }
    }
    try {
      await res.body?.cancel()
    } catch {
      /* ignore */
    }
    return res.status >= 500 ? { err: "unreachable" } : { err: "unresolved" }
  }
  return { err: "unresolved" } // too many hops
}

type Meta = { title: string; artist: string; cover: string }
const EMPTY: Meta = { title: "", artist: "", cover: "" }

async function ytMeta(id: string, url: string): Promise<{ meta: Meta } | { gone: true }> {
  const r = await fetchJson("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(url), {}, 5000)
  if (r.ok)
    return { meta: { title: clean(r.json?.title), artist: channelToArtist(r.json?.author_name), cover: safeCover(r.json?.thumbnail_url) || `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } }
  if (r.status === 404 || r.status === 401 || r.status === 403) return { gone: true }
  return { meta: { ...EMPTY, cover: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` } }
}

async function spMeta(id: string, url: string): Promise<Meta> {
  if (spotifyConfigured()) {
    const r = await spotifyGet("/tracks/" + id)
    if (r.ok && r.json)
      return {
        title: clean(r.json.name),
        artist: clean((Array.isArray(r.json.artists) ? r.json.artists : []).map((a: any) => a?.name).filter(Boolean).join(", ")),
        cover: pickImage(r.json.album?.images),
      }
    log("music-resolve", `spotify track lookup status=${r.status}`)
  }
  const o = await fetchJson("https://open.spotify.com/oembed?url=" + encodeURIComponent(url), {}, 5000)
  if (o.ok) return { title: clean(o.json?.title), artist: "", cover: safeCover(o.json?.thumbnail_url) }
  return EMPTY
}

export default async (req: Request, context: Context): Promise<Response> => {
  if (req.method !== "GET") return fail(405, "ใช้ได้เฉพาะ GET", {}, { allow: "GET" })
  if (req.url.length > 1500) return fail(414, "ลิงก์ยาวเกินไป")

  const rl = rateLimit("music-resolve", clientKey(req, context), 30)
  if (!rl.ok) return fail(429, "เรียกถี่เกินไป รอสักครู่แล้วลองใหม่", {}, { "retry-after": String(rl.retryAfter) })

  const raw = new URL(req.url).searchParams.get("url")
  if (!raw || raw.length > 300) return fail(400, ERR_TH[raw ? "bad" : "empty"])

  const ck = raw.trim()
  const hit = cache.get(ck)
  if (hit) return ok(hit)

  try {
    let p = parseMusicUrl(raw)
    if ("err" in p && p.err === "sp-short" && p.short) {
      const t = await resolveShort(p.short)
      if ("err" in t) {
        log("music-resolve", `short link ${t.err}`)
        return t.err === "unreachable"
          ? fail(502, "เปิดลิงก์ spotify.link ไม่สำเร็จในตอนนี้ ลองใหม่ หรือวางลิงก์เต็มของ open.spotify.com")
          : fail(422, "แปลงลิงก์ spotify.link ไม่สำเร็จ ให้เปิดลิงก์ในเบราว์เซอร์ แล้วคัดลอกลิงก์เต็มของ open.spotify.com มาวาง")
      }
      p = { type: "sp", id: t.id, url: "https://open.spotify.com/track/" + t.id }
    }
    if ("err" in p) return fail(p.err === "empty" || p.err === "bad" ? 400 : 422, ERR_TH[p.err] ?? ERR_TH.unsupported)

    let meta: Meta
    if (p.type === "yt") {
      const m = await ytMeta(p.id, p.url)
      if ("gone" in m) return fail(422, "ไม่พบวิดีโอนี้ หรือเจ้าของไม่อนุญาตให้เล่นบนเว็บอื่น")
      meta = m.meta
    } else {
      meta = await spMeta(p.id, p.url)
    }
    const body = { url: p.url, title: meta.title, artist: meta.artist, cover: meta.cover }
    // Only cache complete answers. If the metadata lookup failed we still return the (valid) URL, but never cache the gap.
    if (!meta.title) return ok(body, 0)
    cache.set(ck, body, CACHE_MS)
    return ok(body, 3600)
  } catch {
    log("music-resolve", "unexpected error")
    return fail(500, "เกิดข้อผิดพลาดภายในระบบ ลองใหม่อีกครั้ง")
  }
}
