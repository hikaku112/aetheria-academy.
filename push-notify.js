// รับ webhook จากฐานข้อมูล (INSERT ลงตาราง notifications) แล้วส่ง Web Push ไปทุกเครื่องของเจ้าของแจ้งเตือน
// ต้องตั้ง env บน Netlify: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:...),
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, PUSH_WEBHOOK_SECRET
const webpush = require('web-push');

const TEXT = {
  post_like: ['มีคนถูกใจโพสต์ของคุณ', '#feed'],
  post_comment: ['มีคนแสดงความคิดเห็นในโพสต์ของคุณ', '#feed'],
  comment_reply: ['มีคนตอบกลับความคิดเห็นของคุณ', '#feed'],
  character_review: ['ตัวละครของคุณมีผลการตรวจสอบ', '#my-chars'],
  account_status: ['สถานะบัญชีของคุณเปลี่ยนแปลง', '#settings'],
  account_role: ['สิทธิ์บัญชีของคุณเปลี่ยนแปลง', '#settings'],
  account_max_characters: ['จำนวนตัวละครสูงสุดของคุณเปลี่ยนแปลง', '#my-chars'],
  news_published: ['มีประกาศใหม่', '#news'],
};

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: '' };
  const E = process.env;
  if (!E.PUSH_WEBHOOK_SECRET || event.headers['x-webhook-secret'] !== E.PUSH_WEBHOOK_SECRET) return { statusCode: 401, body: '' };
  if (!E.VAPID_PUBLIC_KEY || !E.VAPID_PRIVATE_KEY || !E.SUPABASE_URL || !E.SUPABASE_SERVICE_ROLE_KEY) return { statusCode: 500, body: 'not configured' };
  let rec; try { rec = JSON.parse(event.body).record; } catch (_) { return { statusCode: 400, body: '' }; }
  if (!rec || !rec.recipient_owner) return { statusCode: 400, body: '' };

  webpush.setVapidDetails(E.VAPID_SUBJECT || 'mailto:admin@example.com', E.VAPID_PUBLIC_KEY, E.VAPID_PRIVATE_KEY);
  const H = { apikey: E.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + E.SUPABASE_SERVICE_ROLE_KEY };
  const r = await fetch(`${E.SUPABASE_URL}/rest/v1/push_subscriptions?owner_id=eq.${encodeURIComponent(rec.recipient_owner)}&select=endpoint,p256dh,auth`, { headers: H });
  if (!r.ok) return { statusCode: 502, body: '' };
  const subs = await r.json();
  const [body, hash] = TEXT[rec.type] || ['มีการแจ้งเตือนใหม่', '#notifications'];
  const payload = JSON.stringify({ title: 'Aetheria Academy', body, tag: rec.type, url: '/' + hash });

  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) // เครื่องยกเลิกแล้ว ลบทิ้ง
        await fetch(`${E.SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE', headers: H });
    }
  }));
  return { statusCode: 200, body: JSON.stringify({ sent }) };
};
