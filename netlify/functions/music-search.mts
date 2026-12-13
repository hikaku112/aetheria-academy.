// GET /.netlify/functions/music-search?provider=youtube|spotify&q=...
// 200 -> { items: [{ title, artist, cover, url }] }      (the shape musicSearch()/pickMusic() in the page expect)
// 4xx/5xx -> { error: "<Thai message shown to the user>" }  (never 404: the page reads 404 as "function not installed")
import type { Context } from "@netlify/functions"
import {
  TtlCache, channelToArtist, clean, clientKey, dailyBudget, env, fail, fetchJson, log, ok, pickImage, rateLimit,
  safeCover, spotifyConfigured, spotifyGet,
} from "../lib/music-common.mts"

const cache = new TtlCache(300)
const CACHE_MS = 30 * 60_000
const MAX_RESULTS = 8 // Spotify caps /search at 10 since Feb 2026

type Item = { title: string; artist: string; cover: string; url: string }

const NOT_CONFIGURED: Record<string, string> = {
  youtube: "ยังไม่ได้เปิดใช้การค้นหาจาก YouTube (ผู้ดูแลระบบยังไม่ได้ตั้งค่า) ตอนนี้วางลิงก์เพลงเองได้",
  spotify: "ยังไม่ได้เปิดใช้การค้นหาจาก Spotify (ผู้ดูแลระบบยังไม่ได้ตั้งค่า) ตอนนี้วางลิงก์เพลงเองได้",
}

function normalizeQuery(raw: string | null): string | null {
  if (raw === null) return null
  const q = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()
  const len = [...q].length
  return len >= 2 && len <= 100 ? q : null
}

// ---------------- YouTube ----------------
async function searchYouTube(q: string): Promise<Response> {
  const key = env("YOUTUBE_API_KEY")
  if (!key) {
    log("music-search", "YOUTUBE_API_KEY is not set")
    return fail(503, NOT_CONFIGURED.youtube, { code: "not_configured" })
  }
  // YouTube search costs 100 quota units (default 10,000/day). Stop before the shared quota is exhausted.
  const cap = Math.min(Math.max(Number(env("MUSIC_YT_DAILY_LIMIT")) || 90, 1), 100000)
  if (!dailyBudget("yt-search", cap)) {
    return fail(503, "โควตาการค้นหา YouTube ของวันนี้เต็มแล้ว ลองใหม่พรุ่งนี้ หรือวางลิงก์เพลงเองได้", { code: "quota" })
  }
  const p = new URLSearchParams({
    part: "snippet",
    type: "video",
    videoEmbeddable: "true",
    videoSyndicated: "true",
    safeSearch: "moderate",
    maxResults: String(MAX_RESULTS),
    q,
    fields: "items(id/videoId,snippet(title,channelTitle,thumbnails))",
    key,
  })
  if (env("YOUTUBE_MUSIC_ONLY") !== "0") p.set("videoCategoryId", "10") // "Music" category; set YOUTUBE_MUSIC_ONLY=0 to search everything
  const r = await fetchJson("https://www.googleapis.com/youtube/v3/search?" + p.toString(), {}, 7000)
  if (!r.ok) {
    const reason = String(r.json?.error?.errors?.[0]?.reason ?? "").match(/^[A-Za-z]{1,40}$/)?.[0] ?? ""
    log("music-search", `youtube status=${r.status} reason=${reason}`)
    if (/^(quotaExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded)$/.test(reason))
      return fail(503, "โควตาการค้นหา YouTube เต็มชั่วคราว ลองใหม่ภายหลัง หรือวางลิงก์เพลงเอง", { code: "quota" })
    if (r.status === 400 || r.status === 401 || r.status === 403)
      return fail(503, "การตั้งค่าการค้นหา YouTube ไม่ถูกต้อง (แจ้งผู้ดูแลระบบ) ตอนนี้วางลิงก์เพลงเองได้", { code: "misconfigured" })
    return fail(502, "ค้นหาจาก YouTube ไม่สำเร็จในตอนนี้ ลองใหม่อีกครั้ง")
  }
  const items: Item[] = []
  for (const it of Array.isArray(r.json?.items) ? r.json.items : []) {
    const id = it?.id?.videoId
    if (typeof id !== "string" || !/^[\w-]{11}$/.test(id)) continue
    const th = it?.snippet?.thumbnails ?? {}
    items.push({
      title: clean(it?.snippet?.title) || "ไม่ทราบชื่อเพลง",
      artist: channelToArtist(it?.snippet?.channelTitle),
      cover: safeCover(th.medium?.url) || safeCover(th.high?.url) || safeCover(th.default?.url) || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      url: "https://www.youtube.com/watch?v=" + id,
    })
  }
  return ok({ items })
}

// ---------------- Spotify ----------------
async function searchSpotify(q: string): Promise<Response> {
  if (!spotifyConfigured()) {
    log("music-search", "SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET is not set")
    return fail(503, NOT_CONFIGURED.spotify, { code: "not_configured" })
  }
  const p = new URLSearchParams({ q, type: "track", limit: String(MAX_RESULTS) })
  const market = env("SPOTIFY_MARKET").toUpperCase()
  if (/^[A-Z]{2}$/.test(market)) p.set("market", market)
  const r = await spotifyGet("/search?" + p.toString())
  if (!r.ok) {
    if (r.err === "not_configured") return fail(503, NOT_CONFIGURED.spotify, { code: "not_configured" })
    if (r.err === "auth") return fail(503, "การตั้งค่าการค้นหา Spotify ไม่ถูกต้อง (แจ้งผู้ดูแลระบบ) ตอนนี้วางลิงก์เพลงเองได้", { code: "misconfigured" })
    if (r.err === "rate" || r.status === 429) {
      const quota = r.json?.error?.reason === "QUOTA_EXCEEDED"
      const wait = Math.min(Math.max(Number(r.headers?.get("retry-after")) || 30, 1), 120)
      log("music-search", `spotify status=429 quota=${quota}`)
      return quota
        ? fail(503, "โควตาการค้นหา Spotify เต็มชั่วคราว ลองใหม่ภายหลัง หรือวางลิงก์เพลงเอง", { code: "quota" })
        : fail(429, "ค้นหา Spotify ถี่เกินไป รอสักครู่แล้วลองใหม่", {}, { "retry-after": String(wait) })
    }
    log("music-search", `spotify status=${r.status}`)
    if (r.status === 401 || r.status === 403)
      return fail(503, "การตั้งค่าการค้นหา Spotify ไม่ถูกต้อง (แจ้งผู้ดูแลระบบ) ตอนนี้วางลิงก์เพลงเองได้", { code: "misconfigured" })
    return fail(502, "ค้นหาจาก Spotify ไม่สำเร็จในตอนนี้ ลองใหม่อีกครั้ง")
  }
  const items: Item[] = []
  for (const t of Array.isArray(r.json?.tracks?.items) ? r.json.tracks.items : []) {
    if (!t || t.type !== "track" || typeof t.id !== "string" || !/^[A-Za-z0-9]{22}$/.test(t.id)) continue
    if (t.is_playable === false) continue
    items.push({
      title: clean(t.name) || "ไม่ทราบชื่อเพลง",
      artist: clean((Array.isArray(t.artists) ? t.artists : []).map((a: any) => a?.name).filter(Boolean).join(", ")),
      cover: pickImage(t.album?.images),
      url: "https://open.spotify.com/track/" + t.id,
    })
  }
  return ok({ items })
}

// ---------------- handler ----------------
export default async (req: Request, context: Context): Promise<Response> => {
  if (req.method !== "GET") return fail(405, "ใช้ได้เฉพาะ GET", {}, { allow: "GET" })
  if (req.url.length > 1500) return fail(414, "คำค้นยาวเกินไป")

  const rl = rateLimit("music-search", clientKey(req, context), 20)
  if (!rl.ok) return fail(429, "ค้นหาถี่เกินไป รอสักครู่แล้วลองใหม่", {}, { "retry-after": String(rl.retryAfter) })

  const url = new URL(req.url)
  const provider = url.searchParams.get("provider")
  if (provider !== "youtube" && provider !== "spotify") return fail(400, "เลือกแหล่งค้นหาไม่ถูกต้อง (youtube หรือ spotify)")
  const q = normalizeQuery(url.searchParams.get("q"))
  if (!q) return fail(400, "พิมพ์ชื่อเพลงหรือศิลปิน 2-100 ตัวอักษร")

  const ck = provider + "|" + q.toLowerCase()
  const hit = cache.get(ck)
  if (hit) return ok(hit)

  try {
    const res = provider === "youtube" ? await searchYouTube(q) : await searchSpotify(q)
    if (res.status === 200) {
      const body = await res.clone().json()
      cache.set(ck, body, CACHE_MS)
    }
    return res
  } catch {
    log("music-search", "unexpected error")
    return fail(500, "เกิดข้อผิดพลาดภายในระบบค้นหา ลองใหม่อีกครั้ง")
  }
}
