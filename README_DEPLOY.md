# Aetheria music functions: deploy และ checklist

ไฟล์ในโฟลเดอร์นี้ (วางทับ/รวมเข้ากับ repo ของเว็บ **โดยคงโครงสร้างโฟลเดอร์ไว้**):

```
netlify/functions/music-search.mts    GET ?provider=youtube|spotify&q=...   -> { items: [{title, artist, cover, url}] }
netlify/functions/music-resolve.mts   GET ?url=...                           -> { url, title, artist, cover }
netlify/lib/music-common.mts          โค้ดที่ใช้ร่วมกัน (allowlist, parser, rate limit, Spotify token ฯลฯ)
tests/run-tests.mjs                   ชุดทดสอบออฟไลน์ (บริการภายนอกเป็นตัวจำลอง)
tests/contract-with-page.mjs          ทดสอบว่า JS จริงในหน้า HTML ใช้ผลลัพธ์ของฟังก์ชันได้ตรงกัน
package.json  .env.example            ไม่บังคับ (ดูด้านล่าง)
```

**ไม่ได้แก้ HTML และไม่ได้แตะฐานข้อมูล** หน้าเว็บ R6 เรียก `/.netlify/functions/music-search` และ `/.netlify/functions/music-resolve` อยู่แล้ว (ไม่มี `config.path` จึงใช้ URL เดิมได้)

## 1) สิ่งที่ต้องตั้งค่า (Environment Variables)

| ชื่อ | จำเป็นสำหรับ | หมายเหตุ |
|---|---|---|
| `YOUTUBE_API_KEY` | ค้นหา YouTube | ไม่ตั้ง = ค้นหา YouTube ตอบ 503 พร้อมข้อความไทย (ระบบอื่นยังทำงาน) |
| `SPOTIFY_CLIENT_ID` + `SPOTIFY_CLIENT_SECRET` | ค้นหา Spotify, และดึงชื่อศิลปิน Spotify ใน `music-resolve` | ต้องตั้งทั้งคู่ ไม่ตั้ง = ค้นหา Spotify ตอบ 503; `music-resolve` ยังทำงานได้ (ใช้ oEmbed ได้ชื่อเพลง+ปก ไม่ได้ศิลปิน) |
| `SPOTIFY_MARKET` (ไม่บังคับ) | | รหัสประเทศ 2 ตัวอักษร เช่น `TH` |
| `YOUTUBE_MUSIC_ONLY` (ไม่บังคับ) | | ค่าเริ่มต้นค้นเฉพาะหมวด Music; ตั้ง `0` ให้ค้นทุกวิดีโอ |
| `MUSIC_YT_DAILY_LIMIT` (ไม่บังคับ) | | เพดานค้นหา YouTube ต่อวัน (ประมาณการ ต่อ instance) ค่าเริ่มต้น 90 |

`music-resolve` (แปลง `spotify.link`) **ไม่ต้องใช้ key ใด ๆ**

### วิธีได้ key
- **YouTube:** Google Cloud Console → สร้างโปรเจกต์ → เปิดใช้ "YouTube Data API v3" → Credentials → Create credentials → API key → ในหน้า key ตั้ง *API restrictions* ให้จำกัดเฉพาะ YouTube Data API v3 (จำกัดตาม IP ไม่ได้ เพราะ Netlify ไม่มี IP คงที่) การค้นหา 1 ครั้งกินโควตา 100 หน่วย และโควตาเริ่มต้นต่อวันตามที่ Google กำหนดคือ 10,000 หน่วย (ประมาณ 100 ครั้ง/วัน) ดูและขอเพิ่มได้ในหน้า Quotas ของโปรเจกต์
- **Spotify:** developer.spotify.com/dashboard → Create app → คัดลอก Client ID และ Client secret (ช่อง Redirect URI ต้องกรอกตอนสร้างแอป แต่ flow แบบ Client Credentials ไม่ได้ใช้) ตามเอกสาร Spotify เดือน ธ.ค. 2026 แอปใหม่อยู่ใน *Personal tier* (ไว้ใช้ส่วนตัว/ไม่เชิงพาณิชย์) และเจ้าของแอปต้องเป็น Premium ถ้าเว็บเป็นเชิงพาณิชย์ต้องดูเงื่อนไข Business tier เอง

### วิธีตั้งใน Netlify
1. Netlify → เลือกไซต์ → **Environment variables** (อยู่ใต้ Site/Project configuration; ชื่อเมนูอาจต่างตามเวอร์ชัน UI)
2. Add a variable → ใส่ชื่อ/ค่า → **Scopes ต้องรวม "Functions"** → ติ๊กเป็น secret ถ้ามีตัวเลือก
3. **Deploy ใหม่** (ค่าถูกตรึงตาม deploy; ตั้งแล้วไม่ deploy ฟังก์ชันจะไม่เห็นค่า)
4. ห้ามใส่ key ใน HTML, `netlify.toml` (ตัวแปรใน `netlify.toml` ฟังก์ชันมองไม่เห็น) หรือ git

## 2) ขั้นตอน deploy
1. คัดลอกโฟลเดอร์ `netlify/` ไปไว้ราก repo เดียวกับ `Aetheria_index-toggle_r6.html` (โฟลเดอร์ `netlify/functions/` ต้องอยู่นอกโฟลเดอร์ที่ publish)
2. ถ้ามี `package.json` อยู่แล้ว ให้เพิ่มเฉพาะ `devDependencies` และ `scripts` จากไฟล์ตัวอย่าง (ฟังก์ชันไม่มี dependency ตอนรันจริง ชนิดข้อมูลจาก `@netlify/functions` ใช้ตอนตรวจชนิดเท่านั้น); ไม่ต้องสร้าง `netlify.toml` เพิ่ม (ใช้โฟลเดอร์ `netlify/functions` ค่าเริ่มต้น)
3. Deploy ผ่าน Git หรือ Netlify CLI (`netlify deploy --prod`) **การลากโฟลเดอร์ลงหน้าเว็บ (drag & drop) ตามที่เข้าใจจะไม่รวม Functions** ถ้าที่ผ่านมา deploy แบบนั้น ต้องเปลี่ยนวิธี
4. ตั้ง Environment variables ตามข้อ 1 แล้ว deploy ซ้ำ
5. ถ้าตั้ง `YOUTUBE_API_KEY` แล้ว deploy ผ่านแต่ค้นหาตอบ 503 ให้ดู Function log ของ `music-search` (log ระบุแค่ชื่อตัวแปรที่ขาดและรหัสสถานะ ไม่มีค่า key)

## 3) ทดสอบในเครื่อง
```
node tests/run-tests.mjs               # 78 เคส (ใช้ Node 22+; ไม่ต้อง npm install)
node tests/contract-with-page.mjs      # 12 เคส อ่าน ../Aetheria_index-toggle_r6.html หรือส่ง path เป็นอาร์กิวเมนต์
```
ทดสอบทั้งสองชุดใช้ตัวจำลอง **ไม่ได้พิสูจน์** ว่าบริการจริงตอบตามที่ตัวจำลองสมมติ ดูข้อ 4

## 4) Checklist ทดสอบบนเว็บจริง (ยังไม่เคยทำ)
แทน `SITE` ด้วยโดเมนของคุณ

**A. ก่อนตั้ง key (ต้องไม่พัง)**
- [ ] `curl -s "https://SITE/.netlify/functions/music-search?provider=youtube&q=hello"` → status 503, JSON มี `error` ภาษาไทย, ไม่ใช่ 404
- [ ] ในหน้าเว็บ (บัญชีสมาชิก) กดค้นหาเพลง → ขึ้นข้อความไทยนั้น ส่วน "วางลิงก์เพลง" ยังใช้ได้ปกติ
- [ ] `curl -s "https://SITE/.netlify/functions/music-resolve?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ"` → 200 มี `url` (ถ้า oEmbed ฝั่งเซิร์ฟเวอร์ตอบ จะมี `title`)

**B. `spotify.link` (ส่วนที่เสี่ยงที่สุด ผมยังไม่เคยเห็นการ redirect จริงของมัน)**
- [ ] ใช้ลิงก์จริง 3 อัน: แชร์จากแอป Spotify บน iPhone, บน Android, และจากเดสก์ท็อป
- [ ] `curl -s "https://SITE/.netlify/functions/music-resolve?url=<ลิงก์ที่ encode แล้ว>"` → 200 และ `url` เป็น `https://open.spotify.com/track/<22 ตัว>`
- [ ] ในหน้าเว็บ: วางลิงก์ spotify.link ในช่อง "วางลิงก์เพลง" แล้วกดออกจากช่อง → ลิงก์ถูกแทนด้วยลิงก์ track เต็ม และชื่อเพลง/ปกขึ้น
- [ ] ถ้าได้ 422: รัน `curl -sI https://spotify.link/xxxx` แล้วส่งผล header ทั้งหมดมา (ไม่ต้องส่งลิงก์ส่วนตัว ใช้ลิงก์เพลงสาธารณะ) ผมจะปรับตามรูปแบบจริง

**C. หลังตั้ง key และ deploy ซ้ำ**
- [ ] `music-search?provider=youtube&q=<ชื่อเพลงภาษาไทย>` → 200, `items` ไม่เกิน 8, ทุก `url` เป็น `youtube.com/watch?v=`, ปกเป็น `i.ytimg.com`
- [ ] `music-search?provider=spotify&q=...` → 200, ทุก `url` เป็น `open.spotify.com/track/`, ปกเป็น `i.scdn.co`
- [ ] ค้นหาแล้ว "เลือก" ในหน้าเว็บ → บันทึกโปรไฟล์ → รีเฟรช เพลงยังอยู่ (ผ่านเงื่อนไข constraint ในฐานข้อมูลด้วย)
- [ ] ค้นคำเดิมซ้ำ → เร็วขึ้นและ response header มี cache (ตรวจว่าไม่ยิงโควตา YouTube ซ้ำในหน้า Quotas ของ Google)
- [ ] ยิงค้นหาเกิน 20 ครั้ง/นาทีจาก IP เดียว → ได้ 429 + `Retry-After` (หมายเหตุ: ตัวจำกัดอยู่ในหน่วยความจำของแต่ละ instance จึงเป็นการป้องกันแบบหยาบ)
- [ ] Netlify → Functions → Logs ของทั้งสองฟังก์ชัน: ไม่มี key/secret, ไม่มี URL ที่มี `key=`
- [ ] ทดสอบบนมือถือ iPhone/Android และคอมพิวเตอร์ ว่าเครื่องเล่น YouTube/Spotify ที่เลือกมาเล่นได้ (เป็นงานฝั่งหน้าเว็บ ไม่เกี่ยวกับฟังก์ชัน)

## 5) ข้อจำกัดที่ยังเหลือ (ตรงไปตรงมา)
1. **ไม่เคยทดสอบกับของจริง** ทั้ง YouTube Data API, Spotify Web API, oEmbed, `spotify.link` และรันไทม์ Netlify จริง (ที่นี่ไม่มีเครือข่ายออกภายนอก) ผลที่รายงานคือตัวจำลอง ไม่ใช่ของจริง
2. **รูปแบบ redirect ของ `spotify.link` ยังเป็นการสมมติ** โค้ดรองรับ 302 ต่อเนื่อง, Location แบบ `spotify:track:`, และหน้า HTML ที่มีลิงก์ track (อ่านไม่เกิน 64 KB) ถ้าของจริงเป็นแบบอื่น (เช่นต้องรัน JavaScript) จะได้ 422 และหน้าเว็บจะขอให้วางลิงก์เต็มแทน
3. **การจำกัดอัตรา** ทำในโค้ดต่อ instance เท่านั้น ใช้ `config.rateLimit` ของ Netlify ไม่ได้ เพราะต้องตั้ง `path` กำหนดเองซึ่งจะทำให้ URL ที่หน้าเว็บเรียกอยู่ใช้ไม่ได้ ถ้าต้องการแบบแข็งแรง ต้องเปลี่ยนหน้าเว็บไปเรียก path ใหม่ (เช่น `/api/music-search`) ซึ่งเป็นงานแก้ HTML แยกต่างหาก
4. **โควตา YouTube ต่ำมาก** (~100 ค้นหา/วัน) ลดด้วยแคช 30 นาที + เพดานต่อวัน แต่ถ้าสมาชิกค้นหาเยอะต้องขอเพิ่มโควตากับ Google
5. **Spotify:** `/search` จำกัดผลสูงสุด 10 (ใช้ 8) และเงื่อนไขของ Personal tier อาจเปลี่ยนอีก ตรวจในแดชบอร์ด การค้นหาด้วยภาษาไทยกับ API จริงยังไม่ได้ลอง
6. **ชื่อศิลปินของ YouTube** คือชื่อช่อง ตัดคำท้าย " - Topic" ให้ แต่บางช่อง (เช่นค่ายเพลง) ไม่ใช่ชื่อศิลปิน
7. **ฟิลเตอร์หมวด Music (`videoCategoryId=10`)** อาจตัดบางผลออก ปิดได้ด้วย `YOUTUBE_MUSIC_ONLY=0`
8. ไม่ได้รัน type-check (`tsc`) และไม่ได้ลอง bundle ด้วย esbuild ของ Netlify เอง ผมเขียนด้วย TypeScript แบบที่ลบชนิดข้อมูลได้ล้วน ๆ และรันผ่าน Node 22 โดยตรงเท่านั้น ถ้า build ฟ้อง ให้ส่งข้อความ error มา
9. ฟังก์ชัน `music-resolve` ไม่รองรับลิงก์ไฟล์เสียง (.mp3) ซึ่งหน้าเว็บจัดการเองในเครื่องอยู่แล้ว
