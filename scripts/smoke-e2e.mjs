import assert from 'node:assert/strict';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';

const testPassword = randomBytes(24).toString('base64url');
const salt = randomBytes(18);
const passwordHash = `pbkdf2-sha256:210000:${salt.toString('base64url')}:${pbkdf2Sync(testPassword, salt, 210_000, 32, 'sha256').toString('base64url')}`;
const sessionSecret = randomBytes(40).toString('base64url');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!port) throw new Error('Không cấp được cổng loopback cho E2E.');
  return port;
}

function cookieFrom(response) {
  const setCookie = response.headers.get('set-cookie') ?? '';
  const pair = setCookie.split(';', 1)[0];
  assert.match(pair, /^__Host-visionai_session=/);
  return { pair, setCookie };
}

async function waitUntilReady(baseUrl, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Next server thoát sớm (${child.exitCode}).`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { redirect: 'manual' });
      if (response.ok) return;
    } catch {
      // The socket is expected to refuse connections for the first few polls.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Next server không sẵn sàng trong 20 giây.');
}

const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const serverOutput = [];
const child = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
  {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VISIONAI_PASSWORD_HASH: passwordHash,
      VISIONAI_SESSION_SECRET: sessionSecret,
      VISIONAI_AUTH_DB: ':memory:',
      VISIONAI_ALERT_HISTORY_DB: ':memory:',
      VISIONAI_VIDEO_EVENTS_DB: ':memory:',
      VISIONAI_TELEMETRY_DB: ':memory:',
      VISIONAI_TRUST_CLOUDFLARE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  },
);

for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    serverOutput.push(String(chunk));
    if (serverOutput.join('').length > 12_000) serverOutput.shift();
  });
}

try {
  await waitUntilReady(baseUrl, child);

  const loginPage = await fetch(`${baseUrl}/login`, { redirect: 'manual' });
  assert.equal(loginPage.status, 200);
  assert.match(await loginPage.text(), /Đăng nhập vào trung tâm điều khiển/);

  const protectedPage = await fetch(`${baseUrl}/`, { redirect: 'manual' });
  assert.equal(protectedPage.status, 307);
  assert.equal(new URL(protectedPage.headers.get('location'), baseUrl).pathname, '/login');

  // iOS fetches the home-screen icon without going through the login page.
  const appleIcon = await fetch(`${baseUrl}/apple-touch-icon.png`, { redirect: 'manual' });
  assert.equal(appleIcon.status, 200);
  assert.equal(appleIcon.headers.get('content-type'), 'image/png');
  // Add to Home Screen reads the manifest without cookies, then its icons.
  const manifest = await fetch(`${baseUrl}/manifest.webmanifest`, { redirect: 'manual' });
  assert.equal(manifest.status, 200);
  const manifestIcons = (await manifest.json()).icons;
  for (const icon of manifestIcons) {
    const response = await fetch(new URL(icon.src, baseUrl), { redirect: 'manual' });
    assert.equal(response.status, 200, icon.src);
  }

  const loginHeaders = {
    'Content-Type': 'application/json',
    Origin: baseUrl,
    'CF-Connecting-IP': '127.0.0.1',
  };
  const invalid = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: loginHeaders, body: JSON.stringify({ password: `${testPassword}-wrong` }),
  });
  assert.equal(invalid.status, 401);

  const valid = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: loginHeaders, body: JSON.stringify({ password: testPassword }),
  });
  assert.equal(valid.status, 200);
  const session = cookieFrom(valid);
  assert.match(session.setCookie, /HttpOnly/i);
  assert.match(session.setCookie, /Secure/i);
  assert.match(session.setCookie, /SameSite=Strict/i);

  const sessionCheck = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Cookie: session.pair }, redirect: 'manual',
  });
  assert.equal(sessionCheck.status, 200);
  assert.deepEqual(await sessionCheck.json(), { ok: true });

  const dashboard = await fetch(`${baseUrl}/`, {
    headers: { Cookie: session.pair }, redirect: 'manual',
  });
  assert.equal(dashboard.status, 200);
  const dashboardHtml = await dashboard.text();
  assert.match(dashboardHtml, /VisionAI/);
  assert.match(dashboardHtml, /Chế độ ổn định đang bật/);
  assert.match(dashboardHtml, /Active Learning.*Model Lab.*Video Search.*Voice\/PTZ.*Wi-Fi Sensing/s);
  assert.doesNotMatch(dashboardHtml, /Duyệt dữ liệu AI|Phòng thí nghiệm mô hình|AI Video Search|Voice AI Assistant|Wi‑Fi Sensing/);

  const diagnostics = await fetch(`${baseUrl}/api/diagnostics`, {
    headers: { Cookie: session.pair, Origin: baseUrl }, redirect: 'manual',
  });
  assert.equal(diagnostics.status, 200);
  const diagnosticsBody = await diagnostics.json();
  assert.equal(diagnosticsBody.telemetry.available, true);
  assert.ok(Array.isArray(diagnosticsBody.telemetry.snapshots));

  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST', headers: { Cookie: session.pair, Origin: baseUrl }, redirect: 'manual',
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') ?? '', /Expires=Thu, 01 Jan 1970/i);

  console.log(JSON.stringify({
    ok: true,
    checks: ['login-page', 'protected-redirect', 'invalid-login', 'valid-login', 'session', 'stability-mode', 'dashboard', 'diagnostics', 'logout'],
  }));
} catch (error) {
  const output = serverOutput.join('').trim();
  if (output) console.error(output);
  throw error;
} finally {
  if (child.exitCode === null) child.kill();
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    setTimeout(resolve, 5_000).unref();
  });
}
