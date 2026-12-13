// Offline tests: every external service is replaced by a scripted fake. These prove OUR logic
// (validation, mapping, SSRF guards, error handling, secrets hygiene). They do NOT prove that YouTube/Spotify/spotify.link
// behave the way the fakes assume. See README_DEPLOY.md for the real-service checklist.
// Run:  node tests/run-tests.mjs
import assert from "node:assert/strict"

const SECRETS = { YOUTUBE_API_KEY: "FAKE-YT-KEY-for-tests-0123456789", SPOTIFY_CLIENT_ID: "fakeclientid1234", SPOTIFY_CLIENT_SECRET: "fakesecret-abcdef-9876" }
let ENV = {}
globalThis.Netlify = { env: { get: (k) => ENV[k] } }

// ---- console capture (to prove no secret is ever logged) ----
const logs = []
for (const m of ["log", "warn", "error", "info", "debug"]) console[m] = (...a) => logs.push(a.map(String).join(" "))
const out = (...a) => process.stdout.write(a.join(" ") + "\n")

// ---- scripted fetch ----
let routes = []
let calls = []
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  calls.push({ url: u, init })
  for (const r of routes) {
    if (typeof r.match === "string" ? u.startsWith(r.match) : r.match.test(u)) {
      const v = typeof r.reply === "function" ? await r.reply(u, init) : r.reply
      if (v === "throw") throw new TypeError("fetch failed")
      const headers = new Headers(v.headers || {})
      const body = v.body === undefined ? "" : typeof v.body === "string" ? v.body : JSON.stringify(v.body)
      return new Response(v.status === 204 || (v.status >= 300 && v.status < 400) ? null : body, { status: v.status ?? 200, headers })
    }
  }
  throw new Error("UNEXPECTED FETCH (no route): " + u)
}
const setRoutes = (...r) => { routes = r; calls = [] }

const search = (await import("../netlify/functions/music-search.mts")).default
const resolve = (await import("../netlify/functions/music-resolve.mts")).default
const common = await import("../netlify/lib/music-common.mts")

let ipn = 0
const ctx = () => ({ ip: "10.0.0." + ++ipn })
const S = (qs, method = "GET", c = ctx()) => search(new Request("https://site.test/.netlify/functions/music-search?" + qs, { method }), c)
const R = (u, method = "GET", c = ctx()) => resolve(new Request("https://site.test/.netlify/functions/music-resolve?url=" + encodeURIComponent(u), { method }), c)
const J = async (res) => ({ status: res.status, headers: res.headers, body: await res.json() })

let pass = 0, failn = 0
const t = async (name, fn) => {
  try { ENV = {}; logs.length = 0; common.spotifyReset(); await fn(); pass++; out("ok  ", name) }
  catch (e) { failn++; out("FAIL", name, "->", e.message.split("\n")[0]) }
}
const SP_ID = "4uLU6hMCjMI75M1A2tKUQC", YT_ID = "dQw4w9WgXcQ"
const tokenRoute = { match: "https://accounts.spotify.com/api/token", reply: { body: { access_token: "TOKEN-ABC", expires_in: 3600 } } }

// =============== music-search: validation / config ===============
await t("search: POST -> 405", async () => { const r = await J(await S("provider=youtube&q=abc", "POST")); assert.equal(r.status, 405); assert.equal(r.headers.get("allow"), "GET") })
await t("search: bad provider -> 400", async () => assert.equal((await S("provider=apple&q=abc")).status, 400))
await t("search: missing provider -> 400", async () => assert.equal((await S("q=abc")).status, 400))
await t("search: missing q -> 400", async () => assert.equal((await S("provider=youtube")).status, 400))
await t("search: 1-char q -> 400", async () => assert.equal((await S("provider=youtube&q=a")).status, 400))
await t("search: 101-char q -> 400", async () => assert.equal((await S("provider=youtube&q=" + "a".repeat(101))).status, 400))
await t("search: exactly 100 chars accepted (reaches config check)", async () => assert.equal((await S("provider=youtube&q=" + "a".repeat(100))).status, 503))
await t("search: Thai query counted by characters, not bytes", async () => assert.equal((await S("provider=youtube&q=" + encodeURIComponent("เพลงรัก".repeat(14)))).status, 503)) // 98 chars -> valid
await t("search: control chars only -> 400", async () => assert.equal((await S("provider=youtube&q=%00%01%02%1f")).status, 400))
await t("search: no YouTube key -> 503 Thai message, no upstream call, never 404", async () => {
  setRoutes(); const r = await J(await S("provider=youtube&q=hello"))
  assert.equal(r.status, 503); assert.equal(r.body.code, "not_configured"); assert.match(r.body.error, /ยังไม่ได้เปิดใช้การค้นหาจาก YouTube/); assert.equal(calls.length, 0)
})
await t("search: no Spotify creds -> 503 Thai message, no upstream call", async () => {
  setRoutes(); const r = await J(await S("provider=spotify&q=hello"))
  assert.equal(r.status, 503); assert.equal(r.body.code, "not_configured"); assert.equal(calls.length, 0)
})
await t("search: only Spotify id set (no secret) -> still not_configured", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "x" }; setRoutes(); assert.equal((await J(await S("provider=spotify&q=hello"))).body.code, "not_configured")
})

// =============== music-search: YouTube ===============
const ytReply = { body: { items: [
  { id: { videoId: YT_ID }, snippet: { title: "Rick &amp; Roll &#39;93 &quot;Live&quot;", channelTitle: "Rick Astley - Topic", thumbnails: { medium: { url: "https://i.ytimg.com/vi/" + YT_ID + "/mqdefault.jpg" } } } },
  { id: { videoId: "AAAAAAAAAAA" }, snippet: { title: "Evil cover", channelTitle: "Chan", thumbnails: { medium: { url: "https://evil.com/p.gif" } } } },
  { id: { videoId: "bad" }, snippet: { title: "bad id" } },
  { id: { kind: "youtube#channel" }, snippet: { title: "no video id" } },
  { id: { videoId: "BBBBBBBBBBB" }, snippet: { title: "x".repeat(300), channelTitle: "A\u0000B  C" } },
] } }
await t("youtube: success mapping, entity decoding, Topic stripped, bad ids dropped, evil cover replaced", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/youtube/v3/search?", reply: ytReply })
  const r = await J(await S("provider=youtube&q=never+gonna"))
  assert.equal(r.status, 200); const it = r.body.items
  assert.equal(it.length, 3)
  assert.deepEqual(it[0], { title: `Rick & Roll '93 "Live"`, artist: "Rick Astley", cover: "https://i.ytimg.com/vi/" + YT_ID + "/mqdefault.jpg", url: "https://www.youtube.com/watch?v=" + YT_ID })
  assert.equal(it[1].cover, "https://i.ytimg.com/vi/AAAAAAAAAAA/mqdefault.jpg")
  assert.equal(it[2].title.length, 80); assert.equal(it[2].artist, "A B C")
  const u = new URL(calls[0].url)
  assert.equal(u.searchParams.get("maxResults"), "8"); assert.equal(u.searchParams.get("videoEmbeddable"), "true"); assert.equal(u.searchParams.get("type"), "video"); assert.equal(u.searchParams.get("videoCategoryId"), "10"); assert.equal(u.searchParams.get("q"), "never gonna")
})
await t("youtube: YOUTUBE_MUSIC_ONLY=0 removes category filter", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY, YOUTUBE_MUSIC_ONLY: "0" }; setRoutes({ match: "https://www.googleapis.com/", reply: ytReply })
  await S("provider=youtube&q=nocat"); assert.equal(new URL(calls[0].url).searchParams.get("videoCategoryId"), null)
})
await t("youtube: every item passes the same rules the page applies (parse + cover allowlist)", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: ytReply })
  for (const it of (await J(await S("provider=youtube&q=rules"))).body.items) { const p = common.parseMusicUrl(it.url); assert.equal(p.type, "yt"); assert.ok(common.safeCover(it.cover)) }
})
await t("youtube: quotaExceeded -> 503 quota", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: { status: 403, body: { error: { errors: [{ reason: "quotaExceeded" }] } } } })
  const r = await J(await S("provider=youtube&q=quota")); assert.equal(r.status, 503); assert.equal(r.body.code, "quota")
})
await t("youtube: keyInvalid (400) -> 503 misconfigured, no upstream text leaked", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: { status: 400, body: { error: { message: "API key not valid. LEAKCHECK", errors: [{ reason: "keyInvalid" }] } } } })
  const res = await S("provider=youtube&q=badkey"); const txt = await res.text(); assert.equal(res.status, 503); assert.ok(!txt.includes("LEAKCHECK"))
})
await t("youtube: upstream 500 -> 502", async () => { ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: { status: 500, body: {} } }); assert.equal((await S("provider=youtube&q=five")).status, 502) })
await t("youtube: network failure -> 502", async () => { ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: "throw" }); assert.equal((await S("provider=youtube&q=neterr")).status, 502) })
await t("youtube: empty result -> 200 with empty items", async () => { ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: { body: {} } }); const r = await J(await S("provider=youtube&q=nothing")); assert.equal(r.status, 200); assert.deepEqual(r.body.items, []) })
await t("youtube: identical query served from cache (one upstream call)", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: ytReply })
  await S("provider=youtube&q=cachetest"); await S("provider=youtube&q=CacheTest"); assert.equal(calls.length, 1)
})
await t("youtube: daily budget stops upstream calls (MUSIC_YT_DAILY_LIMIT)", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY, MUSIC_YT_DAILY_LIMIT: "2" }; setRoutes({ match: "https://www.googleapis.com/", reply: ytReply })
  const a = await S("provider=youtube&q=budget1"), b = await S("provider=youtube&q=budget2"), c = await J(await S("provider=youtube&q=budget3"))
  // budget counter is shared across earlier tests in this process, so only assert the cap eventually bites and never 404s
  assert.ok([a.status, b.status].every((s) => [200, 503].includes(s))); assert.equal(c.status, 503); assert.equal(c.body.code, "quota")
})

// =============== music-search: Spotify ===============
const spSearch = { body: { tracks: { items: [
  { type: "track", id: SP_ID, name: "Song &amp; Co", artists: [{ name: "A" }, { name: "B" }], album: { images: [{ url: "https://i.scdn.co/image/big", width: 640 }, { url: "https://i.scdn.co/image/mid", width: 300 }, { url: "https://i.scdn.co/image/small", width: 64 }] } },
  { type: "track", id: "Z".repeat(22), name: "Evil img", artists: [], album: { images: [{ url: "https://evil.com/x.png", width: 300 }] } },
  { type: "track", id: "short", name: "bad id", artists: [], album: {} },
  { type: "track", id: "Y".repeat(22), name: "Unplayable", is_playable: false, artists: [], album: {} },
  { type: "episode", id: "X".repeat(22), name: "not a track" },
  null,
] } } }
await t("spotify: success; Basic auth sent; limit=8; mid-size cover; filters junk", async () => {
  ENV = { SPOTIFY_CLIENT_ID: SECRETS.SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET: SECRETS.SPOTIFY_CLIENT_SECRET }
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: spSearch })
  const r = await J(await S("provider=spotify&q=song")); assert.equal(r.status, 200)
  assert.equal(r.body.items.length, 2)
  assert.deepEqual(r.body.items[0], { title: "Song & Co", artist: "A, B", cover: "https://i.scdn.co/image/mid", url: "https://open.spotify.com/track/" + SP_ID })
  assert.equal(r.body.items[1].cover, "")
  assert.equal(calls[0].init.headers.authorization, "Basic " + btoa(`${SECRETS.SPOTIFY_CLIENT_ID}:${SECRETS.SPOTIFY_CLIENT_SECRET}`))
  assert.equal(calls[0].init.body, "grant_type=client_credentials")
  const u = new URL(calls[1].url); assert.equal(u.searchParams.get("limit"), "8"); assert.equal(u.searchParams.get("type"), "track"); assert.equal(calls[1].init.headers.authorization, "Bearer TOKEN-ABC")
})
await t("spotify: token cached across searches", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }; setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: spSearch })
  await S("provider=spotify&q=one1"); await S("provider=spotify&q=two2"); assert.equal(calls.filter((c) => c.url.includes("/api/token")).length, 1)
})
await t("spotify: 401 triggers exactly one token refresh and retry", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }; let n = 0
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: () => (++n === 1 ? { status: 401, body: {} } : spSearch.body && { body: spSearch.body }) })
  const r = await J(await S("provider=spotify&q=refresh")); assert.equal(r.status, 200); assert.equal(calls.filter((c) => c.url.includes("/api/token")).length, 2)
})
await t("spotify: wrong credentials (token 400/401) -> 503 misconfigured", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }; setRoutes({ match: "https://accounts.spotify.com/api/token", reply: { status: 400, body: { error: "invalid_client" } } })
  const r = await J(await S("provider=spotify&q=badcreds")); assert.equal(r.status, 503); assert.equal(r.body.code, "misconfigured")
})
await t("spotify: 429 rate limit -> 429 with Retry-After (capped)", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }; setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: { status: 429, headers: { "retry-after": "9999" }, body: { error: { status: 429 } } } })
  const r = await J(await S("provider=spotify&q=ratelimited")); assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "120")
})
await t("spotify: 429 QUOTA_EXCEEDED -> 503 quota", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }; setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: { status: 429, body: { error: { status: 429, reason: "QUOTA_EXCEEDED" } } } })
  const r = await J(await S("provider=spotify&q=quotahit")); assert.equal(r.status, 503); assert.equal(r.body.code, "quota")
})
await t("spotify: upstream 500 -> 502; network error -> 502", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: { status: 500, body: {} } }); assert.equal((await S("provider=spotify&q=err500")).status, 502)
  common.spotifyReset(); setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: "throw" }); assert.equal((await S("provider=spotify&q=errnet")).status, 502)
})
await t("spotify: SPOTIFY_MARKET honoured only when 2 letters", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec", SPOTIFY_MARKET: "th" }; setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: spSearch })
  await S("provider=spotify&q=market1"); assert.equal(new URL(calls[1].url).searchParams.get("market"), "TH")
  ENV.SPOTIFY_MARKET = "../x"; setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: spSearch }); await S("provider=spotify&q=market2"); assert.equal(new URL(calls.at(-1).url).searchParams.get("market"), null)
})

// =============== rate limiting ===============
await t("search: 21st request from one IP within a minute -> 429 + Retry-After", async () => {
  setRoutes(); const c = { ip: "203.0.113.77" }; let last
  for (let i = 0; i < 21; i++) last = await S("provider=youtube&q=abc", "GET", c)
  assert.equal(last.status, 429); assert.ok(Number(last.headers.get("retry-after")) >= 1)
  assert.equal((await S("provider=youtube&q=abc", "GET", { ip: "203.0.113.78" })).status, 503) // other IP unaffected
})
await t("resolve: 31st request from one IP within a minute -> 429", async () => {
  setRoutes(); const c = { ip: "203.0.113.90" }; let last
  for (let i = 0; i < 31; i++) last = await R("", "GET", c)
  assert.equal(last.status, 429)
})

// =============== music-resolve: input validation ===============
await t("resolve: POST -> 405", async () => assert.equal((await R("https://youtu.be/" + YT_ID, "POST")).status, 405))
await t("resolve: missing url -> 400", async () => assert.equal((await resolve(new Request("https://site.test/x"), ctx())).status, 400))
await t("resolve: url over 300 chars -> 400", async () => assert.equal((await R("https://youtu.be/" + "a".repeat(300))).status, 400))
await t("resolve: garbage -> 400", async () => assert.equal((await R("hello world")).status, 400))
for (const [label, u] of [["evil host", "https://evil.com/watch?v=" + YT_ID], ["lookalike youtube", "https://youtube.com.evil.com/watch?v=" + YT_ID], ["lookalike short", "https://spotify.link.evil.com/abc"],
  ["userinfo trick", "https://spotify.link@evil.com/abc"], ["userinfo on real host", "https://user:pw@spotify.link/abc"], ["port on short host", "https://spotify.link:8443/abc"], ["spotify album", "https://open.spotify.com/album/" + SP_ID],
  ["youtube playlist", "https://www.youtube.com/playlist?list=PLabc"], ["ftp", "ftp://spotify.link/abc"], ["javascript:", "javascript:alert(1)"], ["internal ip", "https://169.254.169.254/latest/meta-data"], ["localhost", "https://localhost/x"], ["audio file (not handled server-side)", "https://cdn.example.com/a.mp3"]])
  await t("resolve: rejects " + label + " without any outbound request", async () => { setRoutes(); const r = await R(u); assert.ok([400, 422].includes(r.status), "status " + r.status); assert.equal(calls.length, 0) })

// =============== music-resolve: full links ===============
await t("resolve: youtube link via oEmbed -> canonical url, title, artist, cover", async () => {
  setRoutes({ match: "https://www.youtube.com/oembed", reply: { body: { title: "Never Gonna", author_name: "Rick Astley - Topic", thumbnail_url: "https://i.ytimg.com/vi/" + YT_ID + "/hqdefault.jpg" } } })
  const r = await J(await R("https://youtu.be/" + YT_ID + "?si=abc")); assert.equal(r.status, 200)
  assert.deepEqual(r.body, { url: "https://www.youtube.com/watch?v=" + YT_ID, title: "Never Gonna", artist: "Rick Astley", cover: "https://i.ytimg.com/vi/" + YT_ID + "/hqdefault.jpg" })
})
await t("resolve: youtube Shorts link", async () => { setRoutes({ match: "https://www.youtube.com/oembed", reply: { body: { title: "S" } } }); const r = await J(await R("https://youtube.com/shorts/" + YT_ID + "?feature=share")); assert.equal(r.body.url, "https://www.youtube.com/watch?v=" + YT_ID) })
await t("resolve: youtube oEmbed evil thumbnail replaced by ytimg", async () => {
  setRoutes({ match: "https://www.youtube.com/oembed", reply: { body: { title: "T", thumbnail_url: "https://evil.com/p.png" } } })
  assert.equal((await J(await R("https://youtu.be/" + YT_ID))).body.cover, "https://i.ytimg.com/vi/" + YT_ID + "/mqdefault.jpg")
})
await t("resolve: youtube oEmbed 404 / 401 -> 422 (never 404)", async () => {
  for (const s of [404, 401, 403]) { setRoutes({ match: "https://www.youtube.com/oembed", reply: { status: s, body: {} } }); const r = await J(await R("https://youtu.be/" + YT_ID + "?x=" + s)); assert.equal(r.status, 422) }
})
await t("resolve: youtube oEmbed network failure -> still 200 with url + derived cover", async () => {
  setRoutes({ match: "https://www.youtube.com/oembed", reply: "throw" }); const r = await J(await R("https://youtu.be/" + YT_ID + "?n=1")); assert.equal(r.status, 200); assert.equal(r.body.title, ""); assert.match(r.body.cover, /^https:\/\/i\.ytimg\.com\//)
})
await t("resolve: spotify full link, no creds -> oEmbed (title+cover, no artist)", async () => {
  setRoutes({ match: "https://open.spotify.com/oembed", reply: { body: { title: "Song", thumbnail_url: "https://i.scdn.co/image/abc" } } })
  const r = await J(await R("https://open.spotify.com/intl-th/track/" + SP_ID + "?si=x")); assert.deepEqual(r.body, { url: "https://open.spotify.com/track/" + SP_ID, title: "Song", artist: "", cover: "https://i.scdn.co/image/abc" })
})
await t("resolve: spotify full link with creds -> Web API gives artist", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/tracks/", reply: { body: { name: "Song", artists: [{ name: "Artist" }], album: { images: [{ url: "https://i.scdn.co/image/m", width: 300 }] } } } })
  const r = await J(await R("https://open.spotify.com/track/" + SP_ID + "?si=creds")); assert.equal(r.body.artist, "Artist"); assert.equal(r.body.cover, "https://i.scdn.co/image/m")
})
await t("resolve: spotify Web API failure falls back to oEmbed; both failing still returns url", async () => {
  ENV = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "sec" }
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/tracks/", reply: { status: 500, body: {} } }, { match: "https://open.spotify.com/oembed", reply: "throw" })
  const r = await J(await R("https://open.spotify.com/track/" + SP_ID + "?fb=1")); assert.equal(r.status, 200); assert.equal(r.body.url, "https://open.spotify.com/track/" + SP_ID); assert.equal(r.body.title, "")
})

// =============== music-resolve: spotify.link (redirect handling) ===============
const redirect = (loc) => ({ status: 302, headers: { location: loc } })
await t("short: 302 -> open.spotify.com/track resolves; request is GET + manual redirect", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/track/" + SP_ID + "?si=abc") }, { match: "https://open.spotify.com/oembed", reply: { body: { title: "T" } } })
  const r = await J(await R("https://spotify.link/AbC123")); assert.equal(r.status, 200); assert.equal(r.body.url, "https://open.spotify.com/track/" + SP_ID)
  assert.equal(calls[0].init.redirect, "manual"); assert.equal(calls[0].init.method, "GET")
})
await t("short: share text containing a spotify.link is accepted", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/track/" + SP_ID) }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await R("ฟังเพลงนี้ https://spotify.link/Zz9?_branch=1 เลย")).status, 200)
})
await t("short: two hops via spotify.app.link then open.spotify.com/intl-th", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://spotify.app.link/xyz") }, { match: "https://spotify.app.link/", reply: redirect("https://open.spotify.com/intl-th/track/" + SP_ID + "?si=q") }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await J(await R("https://spotify.link/two"))).body.url, "https://open.spotify.com/track/" + SP_ID)
})
await t("short: relative Location header resolved against current host", async () => {
  setRoutes({ match: "https://spotify.link/rel", reply: redirect("/next") }, { match: "https://spotify.link/next", reply: redirect("https://open.spotify.com/track/" + SP_ID) }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await R("https://spotify.link/rel")).status, 200)
})
await t("short: Location is a spotify:track: URI", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("spotify:track:" + SP_ID) }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await J(await R("https://spotify.link/uri"))).body.url, "https://open.spotify.com/track/" + SP_ID)
})
await t("short: redirect to evil host -> 422 and the evil host is NEVER contacted", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://evil.example/steal") }, { match: "https://evil.example", reply: { body: "pwned" } })
  const r = await R("https://spotify.link/evil"); assert.equal(r.status, 422); assert.ok(!calls.some((c) => c.url.includes("evil.example")))
})
await t("short: redirect to internal metadata IP / http / userinfo / port -> 422, nothing contacted", async () => {
  for (const loc of ["http://169.254.169.254/latest/", "https://169.254.169.254/", "https://open.spotify.com@evil.example/track/" + SP_ID, "https://spotify.app.link:444/x", "http://spotify.app.link/x", "https://open.spotify.com.evil.example/track/" + SP_ID]) {
    setRoutes({ match: "https://spotify.link/", reply: redirect(loc) }, { match: /^http:\/\/|evil|169\.254/, reply: { body: "pwned" } })
    const r = await R("https://spotify.link/h" + Math.random().toString(36).slice(2)); assert.equal(r.status, 422, loc)
    assert.ok(calls.every((c) => c.url.startsWith("https://spotify.link/")), "contacted: " + calls.map((c) => c.url).join(","))
  }
})
await t("short: redirect loop stops after the hop limit -> 422", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://spotify.link/loop") }); const r = await R("https://spotify.link/loop"); assert.equal(r.status, 422); assert.ok(calls.length <= 6)
})
await t("short: lands on open.spotify.com but not a track (playlist) -> 422", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/playlist/" + SP_ID) }); assert.equal((await R("https://spotify.link/pl")).status, 422)
})
await t("short: 3xx without Location -> 422", async () => { setRoutes({ match: "https://spotify.link/", reply: { status: 302 } }); assert.equal((await R("https://spotify.link/noloc")).status, 422) })
await t("short: 200 HTML interstitial with track URL in meta tags -> resolves", async () => {
  setRoutes({ match: "https://spotify.link/", reply: { status: 200, body: `<html><head><meta property="og:url" content="https://open.spotify.com/track/${SP_ID}?si=z"></head></html>` } }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await J(await R("https://spotify.link/html"))).body.url, "https://open.spotify.com/track/" + SP_ID)
})
await t("short: 200 HTML with URL-encoded / JSON-escaped track URL -> resolves", async () => {
  setRoutes({ match: "https://spotify.link/", reply: { status: 200, body: `{"deeplink":"https:\\/\\/open.spotify.com\\/track\\/${SP_ID}"}` } }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await R("https://spotify.link/esc")).status, 200)
  setRoutes({ match: "https://spotify.link/", reply: { status: 200, body: `x=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F${SP_ID}` } }, { match: "https://open.spotify.com/oembed", reply: { body: {} } })
  assert.equal((await R("https://spotify.link/enc")).status, 200)
})
await t("short: 200 HTML without any track -> 422", async () => { setRoutes({ match: "https://spotify.link/", reply: { status: 200, body: "<html>nothing</html>" } }); assert.equal((await R("https://spotify.link/none")).status, 422) })
await t("short: track URL only beyond the 64 KB read limit is ignored -> 422", async () => {
  setRoutes({ match: "https://spotify.link/", reply: { status: 200, body: "a".repeat(70_000) + `https://open.spotify.com/track/${SP_ID}` } }); assert.equal((await R("https://spotify.link/big")).status, 422)
})
await t("short: spotify.link 5xx / network error -> 502 (not 404)", async () => {
  setRoutes({ match: "https://spotify.link/", reply: { status: 503, body: "" } }); assert.equal((await R("https://spotify.link/s503")).status, 502)
  setRoutes({ match: "https://spotify.link/", reply: "throw" }); assert.equal((await R("https://spotify.link/net")).status, 502)
})
await t("short: spotify.link 404 from the short-link service -> 422 (never passed on as 404)", async () => { setRoutes({ match: "https://spotify.link/", reply: { status: 404, body: "" } }); assert.equal((await R("https://spotify.link/gone")).status, 422) })
await t("short: complete result cached (second call makes no outbound request)", async () => {
  setRoutes({ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/track/" + SP_ID) }, { match: "https://open.spotify.com/oembed", reply: { body: { title: "Cached Song" } } })
  const r1 = await R("https://spotify.link/cache1"); assert.match(r1.headers.get("netlify-cdn-cache-control"), /max-age=3600/)
  const n = calls.length; await R("https://spotify.link/cache1"); assert.equal(calls.length, n)
})
await t("resolve: DEGRADED result (metadata lookup failed) is not cached anywhere; next call retries and heals", async () => {
  setRoutes({ match: "https://www.youtube.com/oembed", reply: "throw" })
  const r1 = await R("https://youtu.be/" + YT_ID + "?heal=1"); assert.equal(r1.status, 200); assert.equal(r1.headers.get("cache-control"), "no-store"); assert.equal(r1.headers.get("netlify-cdn-cache-control"), null)
  assert.equal((await r1.json()).title, "")
  setRoutes({ match: "https://www.youtube.com/oembed", reply: { body: { title: "Back Online", author_name: "X" } } })
  const r2 = await J(await R("https://youtu.be/" + YT_ID + "?heal=1")); assert.equal(r2.body.title, "Back Online"); assert.equal(calls.length, 1)
})

// =============== cross-cutting ===============
await t("no failure path ever returns 404; all error bodies are JSON with a Thai `error` string", async () => {
  ENV = {}; setRoutes()
  const rs = [await S("provider=x&q=ab"), await S("provider=youtube"), await S("provider=youtube&q=ab"), await S("provider=spotify&q=ab"), await R(""), await R("https://evil.com"), await R("https://spotify.link@evil.com/x")]
  for (const r of rs) { assert.notEqual(r.status, 404); const b = await r.json(); assert.match(b.error, /[\u0E00-\u0E7F]/) ; assert.equal(r.headers.get("cache-control"), "no-store") }
})
await t("successful (complete) responses are CDN-cacheable; errors are no-store", async () => {
  ENV = { YOUTUBE_API_KEY: SECRETS.YOUTUBE_API_KEY }; setRoutes({ match: "https://www.googleapis.com/", reply: ytReply })
  const r = await S("provider=youtube&q=headers"); assert.match(r.headers.get("netlify-cdn-cache-control"), /max-age=1800/); assert.equal(r.headers.get("content-type"), "application/json; charset=utf-8"); assert.equal(r.headers.get("access-control-allow-origin"), null)
})
await t("SECRETS: never present in any response body, header, or log line (all paths incl. failures)", async () => {
  ENV = { ...SECRETS }; const seen = []
  const grab = async (res) => seen.push(JSON.stringify([...res.headers]) + (await res.text()))
  setRoutes({ match: "https://www.googleapis.com/", reply: ytReply }); await grab(await S("provider=youtube&q=leak1"))
  setRoutes({ match: "https://www.googleapis.com/", reply: { status: 403, body: { error: { message: "key " + SECRETS.YOUTUBE_API_KEY, errors: [{ reason: "quotaExceeded" }] } } } }); await grab(await S("provider=youtube&q=leak2"))
  setRoutes({ match: "https://www.googleapis.com/", reply: "throw" }); await grab(await S("provider=youtube&q=leak3"))
  setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/search?", reply: spSearch }); await grab(await S("provider=spotify&q=leak4"))
  common.spotifyReset(); setRoutes({ match: "https://accounts.spotify.com/api/token", reply: { status: 400, body: { error: "invalid_client", detail: SECRETS.SPOTIFY_CLIENT_SECRET } } }); await grab(await S("provider=spotify&q=leak5"))
  common.spotifyReset(); setRoutes(tokenRoute, { match: "https://api.spotify.com/v1/tracks/", reply: { status: 500, body: { m: SECRETS.SPOTIFY_CLIENT_SECRET } } }, { match: "https://open.spotify.com/oembed", reply: "throw" }); await grab(await R("https://open.spotify.com/track/" + SP_ID + "?leak=6"))
  const everything = seen.join("\n") + "\n" + logs.join("\n")
  for (const [k, v] of Object.entries(SECRETS)) assert.ok(!everything.includes(v), k + " leaked")
  assert.ok(logs.length > 0, "expected some diagnostic logging")
})

out(`\n${pass} passed, ${failn} failed`)
process.exit(failn ? 1 : 0)
