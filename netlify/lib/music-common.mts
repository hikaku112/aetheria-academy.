// Shared helpers for music-search / music-resolve.
// Erasable TypeScript only (no enums / parameter properties) so Node can run it directly in tests.

// ---------- environment ----------
export const env = (k: string): string => {
  try {
    return String((globalThis as any).Netlify?.env?.get(k) ?? "").trim()
  } catch {
    return ""
  }
}

// ---------- allowlists (must stay in sync with the web page and the Postgres CHECK constraint) ----------
export const COVER_HOSTS =
  /^(i\.ytimg\.com|img\.youtube\.com|i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com)$/

export const safeCover = (u: unknown): string => {
  try {
    const x = new URL(String(u ?? ""))
    return x.protocol === "https:" &&
      !x.username &&
      !x.password &&
      !x.port &&
      COVER_HOSTS.test(x.hostname) &&
      x.href.length <= 500
      ? x.href
      : ""
  } catch {
    return ""
  }
}

// ---------- URL parsing (server copy of the web page's parseMusic; audio files are intentionally NOT handled here) ----------
export type Parsed =
  | { type: "yt" | "sp"; id: string; url: string }
  | { err: string; short?: string }

const firstUrl = (s: unknown): string => {
  const t = String(s ?? "").trim()
  const uri = t.match(/spotify:track:([A-Za-z0-9]{22})/)
  if (uri) return "https://open.spotify.com/track/" + uri[1]
  const u = t.match(/https?:\/\/[^\s<>"']+/)
  return u ? u[0].replace(/[)\]}>.,;:!?\u2026\u3002]+$/, "") : t
}

export function parseMusicUrl(raw: unknown, depth = 0): Parsed {
  const u0 = firstUrl(raw)
  if (!u0) return { err: "empty" }
  let x: URL
  try {
    x = new URL(u0)
  } catch {
    return { err: "bad" }
  }
  if (x.protocol === "http:" && /(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/i.test(x.hostname)) x.protocol = "https:"
  if (x.protocol !== "https:" || x.username || x.password || x.port) return { err: "bad" }
  if (!depth && /^(www\.|m\.)?youtube\.com$/i.test(x.hostname) && x.pathname === "/attribution_link") {
    const q = x.searchParams.get("u")
    if (q && q.startsWith("/") && !q.startsWith("//")) return parseMusicUrl("https://www.youtube.com" + q, 1)
  }
  const h = x.hostname.toLowerCase().replace(/^(www|m|music)\./, "")
  const seg = x.pathname.split("/").filter(Boolean)
  let id: string | null = null
  if (h === "youtu.be") id = seg[0] ?? null
  else if (h === "youtube.com" || h === "youtube-nocookie.com")
    id = x.pathname === "/watch" ? x.searchParams.get("v") : ["shorts", "embed", "live", "v"].includes(seg[0]) ? seg[1] ?? null : null
  if (id && /^[\w-]{11}$/.test(id)) return { type: "yt", id, url: "https://www.youtube.com/watch?v=" + id }
  if (h === "youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com")
    return { err: x.searchParams.get("list") || seg[0] === "playlist" ? "yt-list" : "yt" }
  if (h === "open.spotify.com" || h === "play.spotify.com") {
    let k = seg[0] && /^intl-[a-z-]+$/i.test(seg[0]) ? seg.slice(1) : seg
    if (k[0] === "embed") k = k.slice(1)
    if (k[0] === "track" && /^[A-Za-z0-9]{22}$/.test(k[1] ?? ""))
      return { type: "sp", id: k[1], url: "https://open.spotify.com/track/" + k[1] }
    return { err: ["album", "playlist", "artist", "episode", "show"].includes(k[0]) ? "sp-other" : "sp" }
  }
  if (SHORT_HOSTS.has(h)) return { err: "sp-short", short: x.href }
  return { err: "unsupported" }
}

export const SHORT_HOSTS = new Set(["spotify.link", "spoti.fi", "spotify.app.link"])

export const ERR_TH: Record<string, string> = {
  empty: "ไม่ได้ส่งลิงก์มา",
  bad: "ลิงก์ไม่ถูกต้อง",
  yt: "ลิงก์ YouTube นี้ไม่ใช่ลิงก์วิดีโอเดี่ยว",
  "yt-list": "นี่เป็นลิงก์เพลย์ลิสต์ ต้องใช้ลิงก์ของเพลงเดี่ยว",
  sp: "ลิงก์ Spotify ต้องเป็นลิงก์เพลง (track)",
  "sp-other": "รองรับเฉพาะลิงก์เพลง (track)",
  "sp-short": "แปลงลิงก์ spotify.link ไม่ได้",
  unsupported: "รองรับเฉพาะลิงก์ YouTube และ Spotify",
}

// ---------- responses ----------
const BASE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "x-content-type-options": "nosniff",
}

export const fail = (status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error, ...extra }), {
    status,
    headers: { ...BASE_HEADERS, "cache-control": "no-store", ...headers },
  })

// Successful answers are cacheable at the CDN so repeated identical queries never reach YouTube/Spotify again.
// Pass cdnSeconds = 0 for degraded answers (e.g. upstream metadata lookup failed) so a transient failure is never cached.
export const ok = (body: unknown, cdnSeconds = 1800) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers:
      cdnSeconds > 0
        ? {
            ...BASE_HEADERS,
            "cache-control": "public, max-age=300",
            "netlify-cdn-cache-control": `public, max-age=${cdnSeconds}, stale-while-revalidate=3600`,
          }
        : { ...BASE_HEADERS, "cache-control": "no-store" },
  })

// ---------- logging: strings only, never upstream objects, URLs or credentials ----------
export const log = (tag: string, info: string) => {
  console.warn(`[${tag}] ${String(info).replace(/[^\w .:/=,-]/g, "?").slice(0, 160)}`)
}

// ---------- best-effort rate limiting (per warm instance; Netlify's platform rateLimit needs a custom path, which would break the page's URL) ----------
const buckets = new Map<string, { n: number; reset: number }>()
export function rateLimit(name: string, key: string, limit: number, windowMs = 60_000): { ok: boolean; retryAfter: number } {
  const now = Date.now()
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k)
  const id = name + "|" + key
  let b = buckets.get(id)
  if (!b || b.reset <= now) {
    b = { n: 0, reset: now + windowMs }
    buckets.set(id, b)
  }
  b.n++
  return { ok: b.n <= limit, retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) }
}
export const clientKey = (req: Request, context: any): string =>
  String(context?.ip || req.headers.get("x-nf-client-connection-ip") || "unknown").slice(0, 64)

// Approximate daily budget for expensive upstream calls (YouTube search costs 100 quota units; default quota is 10,000/day).
const daily = new Map<string, { day: string; n: number }>()
export function dailyBudget(name: string, max: number): boolean {
  const day = new Date().toISOString().slice(0, 10)
  const d = daily.get(name)
  if (!d || d.day !== day) {
    daily.set(name, { day, n: 1 })
    return true
  }
  d.n++
  return d.n <= max
}

// ---------- small TTL cache ----------
export class TtlCache {
  m = new Map<string, { v: unknown; exp: number }>()
  max: number
  constructor(max = 300) {
    this.max = max
  }
  get(k: string): unknown {
    const e = this.m.get(k)
    if (!e) return undefined
    if (e.exp <= Date.now()) {
      this.m.delete(k)
      return undefined
    }
    return e.v
  }
  set(k: string, v: unknown, ttlMs: number) {
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string)
    this.m.set(k, { v, exp: Date.now() + ttlMs })
  }
}

// ---------- HTTP helper ----------
export type FetchResult = { ok: boolean; status: number; json?: any; headers?: Headers }
export async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<FetchResult> {
  try {
    const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) })
    const text = await res.text()
    let json: any
    if (text.length <= 512_000) {
      try {
        json = JSON.parse(text)
      } catch {
        /* non-JSON body: ignore */
      }
    }
    return { ok: res.ok, status: res.status, json, headers: res.headers }
  } catch {
    return { ok: false, status: 0 } // network error / timeout; details deliberately dropped
  }
}

// ---------- text helpers ----------
export const decodeEntities = (s: string): string =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d{1,6});/g, (_m, n) => {
      const c = Number(n)
      return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ""
    })

export const clean = (s: unknown, n = 80): string =>
  decodeEntities(String(s ?? ""))
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n)

export const channelToArtist = (s: unknown): string => clean(s).replace(/\s*-\s*Topic$/i, "").trim()

// ---------- Spotify (Client Credentials) ----------
let spToken: { value: string; exp: number } | null = null
let spInflight: Promise<SpToken> | null = null
export type SpToken = { token?: string; err?: "not_configured" | "auth" | "rate" | "upstream" }

export const spotifyConfigured = (): boolean => !!(env("SPOTIFY_CLIENT_ID") && env("SPOTIFY_CLIENT_SECRET"))

export async function spotifyToken(force = false): Promise<SpToken> {
  const id = env("SPOTIFY_CLIENT_ID")
  const secret = env("SPOTIFY_CLIENT_SECRET")
  if (!id || !secret) return { err: "not_configured" }
  if (!force && spToken && spToken.exp > Date.now() + 60_000) return { token: spToken.value }
  if (spInflight) return spInflight
  spInflight = (async (): Promise<SpToken> => {
    const r = await fetchJson(
      "https://accounts.spotify.com/api/token",
      {
        method: "POST",
        headers: {
          authorization: "Basic " + btoa(`${id}:${secret}`),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      },
      6000,
    )
    if (r.ok && typeof r.json?.access_token === "string") {
      const ttl = Math.min(Math.max(Number(r.json.expires_in) || 3600, 60), 3600)
      spToken = { value: r.json.access_token, exp: Date.now() + ttl * 1000 }
      return { token: spToken.value }
    }
    log("spotify", `token request failed status=${r.status}`)
    if (r.status === 429) return { err: "rate" }
    if (r.status === 400 || r.status === 401) return { err: "auth" }
    return { err: "upstream" }
  })().finally(() => {
    spInflight = null
  })
  return spInflight
}
export const spotifyReset = () => {
  spToken = null
  spInflight = null
}

// GET against the Spotify Web API with one automatic token refresh on 401.
export async function spotifyGet(path: string): Promise<FetchResult & { err?: SpToken["err"] }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await spotifyToken(attempt === 1)
    if (!t.token) return { ok: false, status: 0, err: t.err }
    const r = await fetchJson("https://api.spotify.com/v1" + path, { headers: { authorization: "Bearer " + t.token } }, 6000)
    if (r.status === 401 && attempt === 0) continue
    return r
  }
  return { ok: false, status: 401 }
}

export const pickImage = (images: unknown, target = 300): string => {
  if (!Array.isArray(images)) return ""
  const ok = images
    .map((i: any) => ({ u: safeCover(i?.url), w: Number(i?.width) || 0 }))
    .filter((i) => i.u)
  if (!ok.length) return ""
  ok.sort((a, b) => Math.abs((a.w || target) - target) - Math.abs((b.w || target) - target))
  return ok[0].u
}
