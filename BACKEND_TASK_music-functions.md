# งาน Backend ระบบเพลง (แยกจากงานหน้าเว็บ R6)

สถานะ: **เขียนแล้ว** (`netlify/functions/music-search.mts`, `music-resolve.mts`, `netlify/lib/music-common.mts`) ทดสอบกับตัวจำลองเท่านั้น ยังไม่เคยทดสอบกับ YouTube/Spotify/spotify.link จริง ดู `README_DEPLOY.md`
ก่อนหน้านี้: ไม่มีทั้งสองฟังก์ชันในไฟล์ที่ได้รับ (ไม่มี `netlify/functions/`, ไม่มี `netlify.toml`)
หน้าเว็บ R6 เรียกทั้งสอง endpoint แล้ว และทำงานต่อได้เมื่อไม่มี (ขึ้นข้อความไทยบอกผู้ใช้) จึงทำแยกเวลาไหนก็ได้

## 1) `GET /.netlify/functions/music-resolve?url=...`   (จำเป็นต่อ `spotify.link`)
ใช้เมื่อ: (ก) ผู้ใช้วางลิงก์ `spotify.link/xxxx`  (ข) oEmbed ฝั่งเบราว์เซอร์ใช้ไม่ได้ (CORS/บล็อก/หมดเวลา)

คำตอบ 200 JSON: `{ "url": "https://open.spotify.com/track/<22 ตัว>" หรือ "https://www.youtube.com/watch?v=<11 ตัว>",
"title": "", "artist": "", "cover": "https://i.scdn.co/..." }`  (title/artist/cover ไม่บังคับ)
ข้อผิดพลาด: 400 (อินพุตผิด) / 422 (แปลงไม่ได้, ไม่รองรับ, ไม่พบเพลง) / 429 / 502 (ต้นทางไม่ตอบ)  **ห้ามใช้ 404 กับความล้มเหลวใดเลย** เพราะหน้าเว็บถือว่า 404 = ยังไม่ติดตั้งฟังก์ชัน แล้วปิดตัวแปลงตลอด session (แก้จากฉบับก่อนที่เขียนว่า 404 = ไม่พบเพลง)

ข้อกำหนดความปลอดภัย (SSRF):
- รับเฉพาะโฮสต์ `spotify.link`, `spoti.fi`, `open.spotify.com`, `youtu.be`, `www.youtube.com`, `music.youtube.com`
- ตาม redirect เองทีละขั้น (`redirect:'manual'`) สูงสุด 5 ขั้น และตรวจโฮสต์ปลายทางทุกขั้นกับ allowlist เดิม
- ห้ามเชื่อมต่อ IP/โฮสต์ภายใน, ห้ามส่ง cookie/header ของผู้ใช้ต่อ, timeout รวม ≤ 8 วินาที, อ่านเนื้อหาไม่เกิน 64 KB
- คืนเฉพาะ URL แบบ canonical ที่ประกอบขึ้นเองจาก ID (ไม่ส่ง URL ที่ได้มาตรง ๆ กลับไป)
- `cover` คืนเฉพาะโฮสต์ `i.ytimg.com`, `i.scdn.co`, `mosaic.scdn.co`, `image-cdn-*.spotifycdn.com`
- จำกัดอัตราต่อ IP ในโค้ด (ต่อ instance) และแคชเฉพาะผลที่ข้อมูลครบ (ผลที่ดึง metadata ไม่ได้จะไม่ถูกแคช) ไม่ใช้ `config.rateLimit` ของ Netlify เพราะบังคับให้ตั้ง `path` แบบกำหนดเอง ซึ่งจะทำให้ URL `/.netlify/functions/...` ที่หน้าเว็บเรียกอยู่ใช้ไม่ได้

ข้อไม่แน่นอนที่ต้องทดสอบจริง: รูปแบบ redirect ของ `spotify.link` (Branch) ว่าตอบ 302 ตรงไป `open.spotify.com/track/...`
หรือส่งหน้า HTML/JS ที่ต้องอ่าน ID ออกมาเอง ผมยังไม่เคยเรียกจริง จึงยังไม่ควรเขียนโค้ดโดยเดา

## 2) `GET /.netlify/functions/music-search?provider=youtube|spotify&q=...`   (ระยะที่ 3)
สัญญาที่หน้าเว็บคาดหวังอยู่แล้ว (ดู `musicSearch()` และ `pickMusic()`):
`200 { "items": [ { "title": "", "artist": "", "cover": "https://...", "url": "https://open.spotify.com/track/... หรือ https://www.youtube.com/watch?v=..." } ] }`
ข้อผิดพลาด: `{ "error": "ข้อความไทยที่แสดงให้ผู้ใช้ได้" }` พร้อมรหัส 4xx/5xx  จำกัด `q` ≤ 100 ตัวอักษร ผลไม่เกิน ~10 รายการ
หน้าเว็บตรวจ `url` ด้วย `parseMusic` และ `cover` ด้วย allowlist ซ้ำเอง ไม่เชื่อผลจากเซิร์ฟเวอร์

ต้องตัดสินใจก่อนเริ่ม:
- Spotify: ใช้ Web API Search ได้เฉพาะแบบ Client Credentials ต้องมี `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` เป็น env บน Netlify (ห้ามใส่ในหน้าเว็บ)
- YouTube: ใช้ YouTube Data API v3 `search.list` ต้องมี `YOUTUBE_API_KEY` และมีโควตารายวัน (ค้นหาแต่ละครั้งกินโควตามาก)
- ต้องมี `netlify.toml` / โฟลเดอร์ `netlify/functions/` ในรีโปที่ deploy จริง

## เกณฑ์ตรวจรับ
1. `music-resolve` กับ `spotify.link` จริง 3 ลิงก์ (มือถือแชร์ 2, เดสก์ท็อป 1) ได้ URL track ที่ถูกต้อง
2. ลิงก์โดเมนอื่น / ลิงก์ที่ redirect ไปโดเมนนอก allowlist / IP ภายใน ถูกปฏิเสธ
3. `music-search` ทั้งสอง provider ได้ผลที่ผ่าน `parseMusic` ทุกรายการ ไม่มี key รั่วในตอบกลับหรือ log
4. ปิดฟังก์ชัน (404) แล้วหน้าเว็บยังบันทึกลิงก์ YouTube/Spotify ปกติ
