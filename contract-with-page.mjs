// Contract test: runs the REAL client code extracted from the page's HTML (parseMusic, safeCover, getMeta, backendResolve,
// shortToFull, search-result handling) against the REAL function handlers, with only the third-party services faked.
// Run:  node tests/contract-with-page.mjs [path/to/Aetheria_index-toggle_r6.html]
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const htmlPath = process.argv[2] || path.join(here, "../../Aetheria_index-toggle_r6.html")
const html = fs.readFileSync(htmlPath, "utf8")
const scripts = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
const app = scripts.find((s) => s.includes("function parseMusic"))
assert.ok(app, "page script with parseMusic not found")
const a = app.indexOf("const AUDIO="), b = app.indexOf("async function musicLink")
assert.ok(a > 0 && b > a, "could not locate the music client block in the page")
const clientCode = app.slice(a, b)

globalThis.Netlify = { env: { get: (k) => ENV[k] } }
let ENV = {}
const out = (...x) => process.stdout.write(x.join(" ") + "\n")
console.warn = () => {}

const search = (await import("../netlify/functions/music-search.mts")).default
const resolve = (await import("../netlify/functions/music-resolve.mts")).default
const SP_ID = "4uLU6hMCjMI75M1A2tKUQC", YT_ID = "dQw4w9WgXcQ"
let third = [] // scripted third-party routes
let calls = []
let ipn = 0
let browserBlocksThirdParty = false // simulate: the visitor's browser cannot reach YouTube/Spotify oEmbed directly (CORS / ad-blocker)
const serverFetch = async (url, init = {}) => { // what the Netlify function sees: only scripted third parties
  const u = String(url)
  calls.push("server:" + u)
  for (const r of third) if (u.startsWith(r.match)) {
    if (r.reply === "throw") throw new TypeError("fetch failed")
    const v = r.reply
    return new Response(v.status >= 300 && v.status < 400 ? null : typeof v.body === "string" ? v.body : JSON.stringify(v.body ?? {}), { status: v.status ?? 200, headers: v.headers || {} })
  }
  throw new Error("unscripted server fetch " + u)
}
globalThis.fetch = serverFetch
const realFetch = async (url, init = {}) => { // what the page sees
  const u = String(url)
  calls.push("page:" + u)
  const ctx = { ip: "198.51.100." + ++ipn }
  if (u.startsWith("/.netlify/functions/music-resolve")) return resolve(new Request("https://site.test" + u), ctx)
  if (u.startsWith("/.netlify/functions/music-search")) return search(new Request("https://site.test" + u), ctx)
  if (browserBlocksThirdParty) throw new TypeError("Failed to fetch")
  return serverFetch(url, init)
}
const make = new Function("fetch", "AbortController", "setTimeout", "clearTimeout", clientCode + ";return {parseMusic,safeCover,getMeta,shortToFull,backendResolve,oembed,cleanMusic,reset:()=>{MC.clear();BE=true},be:()=>BE}")
const C = make(realFetch, AbortController, setTimeout, clearTimeout)

let pass = 0, failn = 0
const t = async (n, fn) => { try { ENV = {}; third = []; calls = []; browserBlocksThirdParty = false; C.reset(); await fn(); pass++; out("ok  ", n) } catch (e) { failn++; out("FAIL", n, "->", e.message.split("\n").slice(0,6).join(" | ")) } }
const redirect = (loc) => ({ status: 302, headers: { location: loc } })

await t("page.shortToFull(spotify.link) <- real music-resolve", async () => {
  third = [{ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/track/" + SP_ID + "?si=a") }, { match: "https://open.spotify.com/oembed", reply: { body: { title: "T", thumbnail_url: "https://i.scdn.co/image/x" } } }]
  const r = await C.shortToFull("https://spotify.link/AbC"); assert.equal(r.type, "sp"); assert.equal(r.id, SP_ID); assert.equal(C.be(), true)
})
await t("page treats my 422 as a normal failure and keeps the resolver enabled (BE stays true)", async () => {
  third = [{ match: "https://spotify.link/", reply: redirect("https://evil.example/x") }]
  assert.equal(await C.shortToFull("https://spotify.link/bad"), null); assert.equal(C.be(), true)
})
await t("page treats 502 as failure, resolver stays enabled", async () => {
  third = [{ match: "https://spotify.link/", reply: { status: 503 } }]; assert.equal(await C.shortToFull("https://spotify.link/down"), null); assert.equal(C.be(), true)
})
await t("page.getMeta: browser CANNOT reach oEmbed but the server can -> full title/artist/cover from music-resolve (YouTube)", async () => {
  browserBlocksThirdParty = true
  third = [{ match: "https://www.youtube.com/oembed", reply: { body: { title: "Server Title", author_name: "Chan - Topic", thumbnail_url: "https://i.ytimg.com/vi/" + YT_ID + "/hqdefault.jpg" } } }]
  const m = await C.getMeta(C.parseMusic("https://youtu.be/" + YT_ID))
  assert.equal(m.ok, true); assert.equal(m.via, "backend"); assert.equal(m.title, "Server Title"); assert.equal(m.artist, "Chan"); assert.equal(m.cover, "https://i.ytimg.com/vi/" + YT_ID + "/hqdefault.jpg")
  assert.ok(calls.some((c) => c.startsWith("server:https://www.youtube.com/oembed")))
})
await t("page.getMeta: browser CANNOT reach Spotify oEmbed; server has creds -> artist filled from Web API", async () => {
  browserBlocksThirdParty = true; ENV = { SPOTIFY_CLIENT_ID: "i", SPOTIFY_CLIENT_SECRET: "s" }
  third = [{ match: "https://accounts.spotify.com/api/token", reply: { body: { access_token: "T", expires_in: 3600 } } }, { match: "https://api.spotify.com/v1/tracks/", reply: { body: { name: "Song", artists: [{ name: "Artist" }], album: { images: [{ url: "https://i.scdn.co/image/m", width: 300 }] } } } }]
  const m = await C.getMeta(C.parseMusic("https://open.spotify.com/track/" + SP_ID))
  assert.deepEqual([m.ok, m.via, m.title, m.artist, m.cover], [true, "backend", "Song", "Artist", "https://i.scdn.co/image/m"])
})
await t("page.getMeta: browser reaches oEmbed itself -> backend not called at all", async () => {
  third = [{ match: "https://www.youtube.com/oembed", reply: { body: { title: "Direct", author_name: "X" } } }]
  const m = await C.getMeta(C.parseMusic("https://youtu.be/" + YT_ID)); assert.equal(m.title, "Direct"); assert.ok(!calls.some((c) => c.includes("music-resolve")))
})
await t("page.getMeta: browser blocked AND server cannot reach oEmbed -> url + derived cover, empty title (page lets the member type it)", async () => {
  browserBlocksThirdParty = true; third = [{ match: "https://www.youtube.com/oembed", reply: "throw" }]
  const m = await C.getMeta(C.parseMusic("https://youtu.be/ZZZZZZZZZZZ")); assert.equal(m.ok, true) // backend still answers 200 with url + derived cover
  assert.equal(m.title, ""); assert.equal(m.cover, "https://i.ytimg.com/vi/ZZZZZZZZZZZ/mqdefault.jpg")
})
await t("page: backend result with a DIFFERENT track id is rejected by the page", async () => {
  // function returns canonical url for the id it was given, so mismatch can only come from a tampered response; verify page-side guard directly
  const origFetch = realFetch
  const r = C.parseMusic("https://youtu.be/" + YT_ID)
  const tampered = async (u, i) => (String(u).startsWith("/.netlify/functions/music-resolve") ? new Response(JSON.stringify({ url: "https://www.youtube.com/watch?v=AAAAAAAAAAA", title: "WRONG" }), { status: 200 }) : origFetch(u, i))
  const C2 = new Function("fetch", "AbortController", "setTimeout", "clearTimeout", clientCode + ";return {getMeta}")(tampered, AbortController, setTimeout, clearTimeout)
  third = [{ match: "https://www.youtube.com/oembed", reply: "throw" }]
  assert.equal((await C2.getMeta(r)).ok, false)
})
await t("page: music-resolve not deployed (404) -> resolver disabled for the session, no crash", async () => {
  const C3 = new Function("fetch", "AbortController", "setTimeout", "clearTimeout", clientCode + ";return {shortToFull,be:()=>BE}")(async () => new Response("Not Found", { status: 404 }), AbortController, setTimeout, clearTimeout)
  assert.equal(await C3.shortToFull("https://spotify.link/x"), null); assert.equal(C3.be(), false)
})

// ---- search results vs the page's own pickMusic() rules ----
await t("page rules accept every real music-search item (YouTube + Spotify)", async () => {
  ENV = { YOUTUBE_API_KEY: "k", SPOTIFY_CLIENT_ID: "i", SPOTIFY_CLIENT_SECRET: "s" }
  third = [
    { match: "https://www.googleapis.com/", reply: { body: { items: [{ id: { videoId: YT_ID }, snippet: { title: "A", channelTitle: "B", thumbnails: { medium: { url: "https://i.ytimg.com/vi/" + YT_ID + "/mqdefault.jpg" } } } }] } } },
    { match: "https://accounts.spotify.com/api/token", reply: { body: { access_token: "T", expires_in: 3600 } } },
    { match: "https://api.spotify.com/v1/search", reply: { body: { tracks: { items: [{ type: "track", id: SP_ID, name: "N", artists: [{ name: "Z" }], album: { images: [{ url: "https://i.scdn.co/image/a", width: 300 }] } }] } } } },
  ]
  for (const p of ["youtube", "spotify"]) {
    const res = await realFetch("/.netlify/functions/music-search?provider=" + p + "&q=" + encodeURIComponent("เพลง test")); assert.equal(res.status, 200)
    const j = await res.json(); assert.ok(Array.isArray(j.items) && j.items.length === 1)
    for (const x of j.items) { // identical to pickMusic(): parseMusic(x.url) must succeed, cover must survive safeCover, title/artist are strings
      const r = C.parseMusic(x.url); assert.ok(r.type, "page would reject " + x.url); assert.equal(r.url, x.url)
      assert.equal(C.safeCover(x.cover), x.cover); assert.equal(typeof x.title, "string"); assert.equal(typeof x.artist, "string")
      assert.deepEqual(Object.keys(x).sort(), ["artist", "cover", "title", "url"])
    }
  }
})
await t("page error path: music-search 503 body has a Thai `error` the page shows via j.error", async () => {
  const res = await realFetch("/.netlify/functions/music-search?provider=youtube&q=hello"); const j = await res.json()
  assert.equal(res.ok, false); assert.notEqual(res.status, 404); assert.match(j.error, /[\u0E00-\u0E7F]/)
})
await t("page cleanMusic accepts the canonical URLs the functions produce", async () => {
  third = [{ match: "https://spotify.link/", reply: redirect("https://open.spotify.com/track/" + SP_ID) }, { match: "https://open.spotify.com/oembed", reply: { body: { title: "T" } } }]
  const res = await realFetch("/.netlify/functions/music-resolve?url=" + encodeURIComponent("https://spotify.link/q")); const j = await res.json()
  const cm = C.cleanMusic({ url: j.url, title: j.title, artist: j.artist, cover: j.cover }); assert.equal(cm.url, j.url)
})

out(`\n${pass} passed, ${failn} failed`)
process.exit(failn ? 1 : 0)
