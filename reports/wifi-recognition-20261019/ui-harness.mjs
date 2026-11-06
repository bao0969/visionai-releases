// Local UI/HTTP fixture only. These generated packets are not recognition evidence.
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import http from 'node:http';
const password = 'wifi-ui-example-password';
const salt = randomBytes(18);
const base = 'http://127.0.0.1:47620';
const env = { ...process.env, VISIONAI_PASSWORD_HASH: `pbkdf2-sha256:210000:${salt.toString('base64url')}:${pbkdf2Sync(password, salt, 210000, 32, 'sha256').toString('base64url')}`,
  VISIONAI_SESSION_SECRET: randomBytes(40).toString('base64url'), TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '',
  VISIONAI_TRUST_CLOUDFLARE: '1', VISIONAI_AUTH_DB: ':memory:', VISIONAI_WIFI_SENSING_DB: ':memory:', VISIONAI_ALERT_HISTORY_DB: ':memory:',
  VISIONAI_VIDEO_EVENTS_DB: ':memory:', VISIONAI_TELEMETRY_DB: ':memory:', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' };
delete env.VERCEL;
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '47619'],
  { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
// Local reverse-proxy fixture supplies the same trusted ingress header as the existing HTTP smoke.
const proxy = http.createServer((req, res) => {
  const upstream = http.request({ host: '127.0.0.1', port: 47619, path: req.url, method: req.method,
    headers: { ...req.headers, 'cf-connecting-ip': '127.0.0.1' } }, response => {
    res.writeHead(response.statusCode, response.headers); response.pipe(res);
  });
  upstream.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(upstream);
});
proxy.listen(47620, '127.0.0.1');
const stop = () => { clearInterval(interval); proxy.close(); server.kill(); };
let interval;
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
try {
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (server.exitCode !== null) throw new Error('Local fixture server exited.');
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ready) throw new Error('Local fixture server did not start.');
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
  if (!login.ok) throw new Error(`Fixture login status ${login.status}`);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const paired = await fetch(`${base}/api/wifi-sensing/devices`, { method: 'POST', headers: { origin: base, cookie } });
  if (!paired.ok) throw new Error(`Fixture pairing status ${paired.status}`);
  const { id, token } = await paired.json();
  const bootAt = Date.now() - 1000;
  let seq = 0, last = 0;
  const post = async () => {
    const until = Date.now() - bootAt;
    const lines = [];
    for (let t = last; t < until; t += 200) lines.push(JSON.stringify({ type: 'csi_features', protocolVersion: 1, boot: 12345, seq: ++seq,
      timeMs: t, csiPackets: seq * 8, windowPackets: 8, dropped: 0, rssi: -55, channel: 10, csiLen: 512,
      jitter: 0.02 + 0.002 * Math.sin(t), jitterSlow: 0.03, amplitude: [800, 920, 1040, 1160, 1280, 1400, 1520, 1640] }));
    last = until;
    await fetch(`${base}/api/wifi-sensing/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': id,
      authorization: `Bearer ${token}` }, body: JSON.stringify({ lines: lines.slice(-30) }) });
  };
  await post();
  interval = setInterval(() => void post(), 2000);
  console.log(JSON.stringify({ fixture: true, base, loginPassword: password, note: 'Synthetic local UI test, no production database or Telegram.' }));
  setTimeout(() => { stop(); process.exit(0); }, 10 * 60_000);
} catch (error) { stop(); console.error(error.message); process.exit(1); }
