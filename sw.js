// Aetheria service worker (r10): รับ Web Push แล้วแสดงในแถบแจ้งเตือนของเครื่อง
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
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
// r10b
