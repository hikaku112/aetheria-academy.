// Aetheria service worker (r11): รับ Web Push แล้วแสดงในแถบแจ้งเตือนของเครื่อง + แคช "ไฟล์ static ที่ระบุไว้เท่านั้น"
// ไม่แคช: หน้า HTML, ข้อมูล API/Supabase (REST, Auth, Storage และลิงก์รูปแบบ signed), Netlify Functions, คำขอที่ไม่ใช่ GET, หรือคำขอที่มี Authorization
// รายการที่แคชได้ (ทุกอย่างนอกรายการนี้ปล่อยผ่านไปเครือข่ายตามปกติ):
//   1) ไลบรารี supabase-js ที่ล็อกเวอร์ชันบน jsdelivr  -> cache-first (ไฟล์ตามเวอร์ชันไม่เปลี่ยน)
//   2) Google Fonts (css และไฟล์ฟอนต์)                  -> stale-while-revalidate
//   3) ไฟล์ภาพ/ฟอนต์ static ของเว็บเอง (png jpg webp svg ico woff2) นอกโฟลเดอร์ฟังก์ชัน -> stale-while-revalidate
const CACHE='aetheria-static-r11',MAX_ENTRIES=60;
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const k of await caches.keys())if(k.startsWith('aetheria-static-')&&k!==CACHE)await caches.delete(k);
  await self.clients.claim();
})()));
const SUPABASE_LIB=/^\/npm\/@supabase\/supabase-js@\d+\.\d+\.\d+\/dist\/umd\/[\w.-]+\.js$/;
const STATIC_EXT=/\.(?:png|jpe?g|webp|gif|svg|ico|woff2?)$/i;
function policy(req){
  if(req.method!=='GET'||req.headers.has('authorization')||req.headers.has('range')||req.mode==='navigate')return null;
  let u;try{u=new URL(req.url)}catch(_){return null}
  if(u.protocol!=='https:'&&u.origin!==self.location.origin)return null;
  if(u.search&&/[?&](token|apikey|access_token|jwt)=/i.test(u.search))return null;       // ลิงก์ signed / มีโทเค็น ห้ามแคช
  if(u.hostname==='cdn.jsdelivr.net')return SUPABASE_LIB.test(u.pathname)?'cache-first':null;
  if(u.hostname==='fonts.googleapis.com'||u.hostname==='fonts.gstatic.com')return 'swr';
  if(u.origin===self.location.origin&&!u.pathname.startsWith('/.netlify/')&&u.pathname!=='/sw.js'&&STATIC_EXT.test(u.pathname))return 'swr';
  return null;
}
// ขอแบบ cors/ไม่ส่งคุกกี้ เพื่อได้ผลลัพธ์ปกติ (ไม่ใช่ opaque ที่กินโควตาแคชมาก); เก็บเฉพาะ 200 OK
const fetchStatic=req=>{const u=new URL(req.url);return fetch(u.origin===self.location.origin?req:new Request(req.url,{mode:'cors',credentials:'omit'}))};
async function put(cache,req,res){
  if(!res||res.status!==200||res.type==='opaque')return;
  await cache.put(req,res.clone());
  const ks=await cache.keys();if(ks.length>MAX_ENTRIES)for(const k of ks.slice(0,ks.length-MAX_ENTRIES))await cache.delete(k);
}
self.addEventListener('fetch',e=>{
  const req=e.request,p=policy(req);if(!p)return;
  e.respondWith((async()=>{
    const cache=await caches.open(CACHE),hit=await cache.match(req.url);
    if(p==='cache-first'){if(hit)return hit;const r=await fetchStatic(req);e.waitUntil(put(cache,req.url,r));return r}
    const net=fetchStatic(req).then(async r=>{await put(cache,req.url,r);return r});
    if(hit){e.waitUntil(net.catch(()=>{}));return hit}
    return net;
  })().catch(()=>fetch(req)));
});
self.addEventListener('push',e=>{
  let d={};try{d=e.data?e.data.json():{}}catch(_){d={body:e.data?e.data.text():''}}
  const title=d.title||'Aetheria Academy';
  e.waitUntil(self.registration.showNotification(title,{
    body:d.body||'มีการแจ้งเตือนใหม่',
    tag:d.tag||'aetheria',renotify:true,
    icon:d.icon||'/icon-192.png',badge:d.badge||'/icon-192.png',
    data:{url:d.url||'/'}
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||'/';
  e.waitUntil((async()=>{
    const all=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const c of all){
      if(new URL(c.url).origin===self.location.origin){
        await c.focus();c.postMessage({type:'aetheria-push-open',url});return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
self.addEventListener('pushsubscriptionchange',e=>{
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>l.forEach(c=>c.postMessage({type:'aetheria-push-resync'}))));
});
// r11
