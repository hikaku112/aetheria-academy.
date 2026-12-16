// ส่ง VAPID public key ให้หน้าเว็บใช้สมัครรับแจ้งเตือน (public key เปิดเผยได้)
export default async () => {
  const key = process.env.VAPID_PUBLIC_KEY;
  if (!key) return new Response(JSON.stringify({ error: 'not configured' }), { status: 500, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ key }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
};
