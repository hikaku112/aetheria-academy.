// ส่งแจ้งเตือนทดสอบไปทุกเครื่องของผู้ที่ล็อกอินอยู่ (ตรวจตัวตนจาก access token ของ Supabase)
import webpush from 'web-push';

const last = new Map(); // กันกดถี่: 1 ครั้งต่อ 10 วินาทีต่อบัญชี (ต่อ instance)
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const E = process.env;
  if (!E.VAPID_PUBLIC_KEY || !E.VAPID_PRIVATE_KEY || !E.SUPABASE_URL || !E.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'not configured' }, 500);
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!tok) return json({ error: 'auth' }, 401);

  const u = await fetch(`${E.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: E.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + tok } });
  if (!u.ok) return json({ error: 'auth' }, 401);
  const uid = (await u.json()).id;
  if (!uid) return json({ error: 'auth' }, 401);

  const now = Date.now();
  if (now - (last.get(uid) || 0) < 10000) return json({ error: 'rate' }, 429);
  last.set(uid, now);

  webpush.setVapidDetails(E.VAPID_SUBJECT || 'mailto:admin@example.com', E.VAPID_PUBLIC_KEY, E.VAPID_PRIVATE_KEY);
  const H = { apikey: E.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + E.SUPABASE_SERVICE_ROLE_KEY };
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/push_subscriptions?owner_id=eq.${encodeURIComponent(uid)}&select=endpoint,p256dh,auth`, { headers: H });
  if (!r.ok) return json({ error: 'db' }, 502);
  const subs = await r.json();
  const payload = JSON.stringify({ title: 'Aetheria Academy', body: 'ทดสอบการแจ้งเตือนสำเร็จ', tag: 'test', url: '/' });
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 300 }); sent++; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410)
        await fetch(`${E.SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE', headers: H });
    }
  }));
  return json({ sent });
};
