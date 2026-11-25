import { spawn } from 'node:child_process';
import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import type { Session } from 'electron';

export const LOCAL_SERVER_PORT = 41732;
export const LOCAL_SERVER_URL = `http://127.0.0.1:${LOCAL_SERVER_PORT}`;
const SESSION_COOKIE = '__Host-visionai_session';
const ALERT_SETTING = /^(VISIONAI_ALERT_PROVIDER|ZALO_BOT_TOKEN|ZALO_CHAT_ID|MESSENGER_PAGE_ID|MESSENGER_PAGE_ACCESS_TOKEN|MESSENGER_RECIPIENT_PSID|TWILIO_ACCOUNT_SID|TWILIO_API_KEY_SID|TWILIO_API_KEY_SECRET|VISIONAI_CALL_FROM|VISIONAI_CALL_TO)$/;
const INTEGRATION_SETTING = /^(IMOU_[A-Z0-9_]+|TELEGRAM_[A-Z0-9_]+|OPENAI_API_KEY|VOICE_[A-Z0-9_]+|VISIONAI_MOBILE_[A-Z0-9_]+)$/;

export function bundledServerPath(resourcesPath: string) {
  const directory = join(resourcesPath, 'visionai-local');
  return existsSync(join(directory, 'server.js')) ? directory : null;
}

function applyIntegrationSettings(directory: string, dataPath: string) {
  const file = join(dataPath, 'desktop.env');
  if (!existsSync(file)) {
    const example = join(directory, 'desktop.env.example');
    if (existsSync(example)) copyFileSync(example, file);
  }
  if (existsSync(file)) {
    for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (ALERT_SETTING.test(key)) process.env[key] = value;
      else if (INTEGRATION_SETTING.test(key)) process.env[key] ??= value;
    }
  }
  process.env.VOICE_AI_ENABLED ??= 'true';
  process.env.VOICE_PTZ_ENABLED ??= 'true';
}

export async function startLocalServer(directory: string, dataPath: string, onUnexpectedExit: () => void) {
  mkdirSync(dataPath, { recursive: true });
  applyIntegrationSettings(directory, dataPath);
  const password = randomBytes(32).toString('base64url');
  const probeKey = randomBytes(32).toString('hex');
  const salt = randomBytes(18);
  const hash = pbkdf2Sync(password, salt, 210_000, 32, 'sha256');
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(LOCAL_SERVER_PORT),
    HOSTNAME: '127.0.0.1',
    VISIONAI_DESKTOP_LOOPBACK: '1',
    VISIONAI_DESKTOP_PROBE_KEY: probeKey,
    VISIONAI_SESSION_SECRET: randomBytes(40).toString('base64url'),
    VISIONAI_PASSWORD_HASH: `pbkdf2-sha256:210000:${salt.toString('base64url')}:${hash.toString('base64url')}`,
    VISIONAI_AUTH_DB: join(dataPath, 'auth.db'),
    VISIONAI_ALERT_HISTORY_DB: join(dataPath, 'alert-history.db'),
    VISIONAI_KNOWN_PEOPLE_DB: join(dataPath, 'known-people.db'),
    VISIONAI_VIDEO_EVENTS_DB: join(dataPath, 'video-events.db'),
    VISIONAI_TELEMETRY_DB: join(dataPath, 'telemetry.db'),
    VISIONAI_WIFI_SENSING_DB: join(dataPath, 'wifi-sensing.db'),
    VISIONAI_AI_REVIEW_DB: join(dataPath, 'ai-review.db'),
    VISIONAI_MODEL_LAB_DB: join(dataPath, 'model-lab.db'),
  };
  for (const key of ['VERCEL', 'CF_PAGES', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'VISIONAI_TRUST_CLOUDFLARE',
    'NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE']) delete environment[key];

  const child = spawn(join(directory, 'node.exe'), [join(directory, 'desktop-host.cjs')], {
    cwd: directory,
    env: environment,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  let exited = false;
  let ready = false;
  let stopping = false;
  child.once('error', () => { exited = true; });
  child.once('exit', () => {
    exited = true;
    if (ready && !stopping) onUnexpectedExit();
  });

  function stop() {
    stopping = true;
    if (child.connected) child.disconnect();
    else if (!exited) child.kill();
  }

  // A different service holding the port must never get the password or the
  // renderer's privileged camera bridge. Verify this exact child before login.
  async function isOurServer() {
    if (exited) return false;
    const nonce = randomBytes(32).toString('hex');
    const proof = createHmac('sha256', probeKey).update(nonce).digest('hex');
    try {
      const response = await fetch(`${LOCAL_SERVER_URL}/api/health`, {
        headers: { 'X-VisionAI-Desktop-Nonce': nonce },
        redirect: 'error',
        signal: AbortSignal.timeout(1_000),
      });
      await response.body?.cancel();
      return response.ok && response.headers.get('x-visionai-desktop-proof') === proof;
    } catch {
      return false;
    }
  }

  const deadline = Date.now() + 23_000;
  while (!exited && Date.now() < deadline) {
    if (await isOurServer()) {
      ready = true;
      break;
    }
    await delay(200);
  }
  if (!ready) {
    stop();
    throw new Error('Không khởi động được dịch vụ cục bộ VisionAI. Kiểm tra ứng dụng đang dùng cổng 41732.');
  }

  let login: Promise<void> | null = null;
  function openSession(browserSession: Session) {
    login ??= (async () => {
      if (!await isOurServer()) throw new Error('Không xác minh được dịch vụ cục bộ VisionAI.');
      const response = await fetch(`${LOCAL_SERVER_URL}/api/auth/login`, {
        method: 'POST',
        headers: { Origin: LOCAL_SERVER_URL, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      const cookie = response.headers.get('set-cookie') ?? '';
      await response.body?.cancel();
      const match = new RegExp(`^${SESSION_COOKIE}=([\\w.-]+);`, 'i').exec(cookie);
      const maxAge = Number(/\bMax-Age=(\d+)/i.exec(cookie)?.[1]);
      if (!response.ok || !match || !Number.isFinite(maxAge) || maxAge <= 0) {
        throw new Error('Dịch vụ VisionAI từ chối tạo phiên cục bộ.');
      }
      await browserSession.cookies.set({
        url: LOCAL_SERVER_URL.replace('http:', 'https:'),
        name: SESSION_COOKIE,
        value: match[1],
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        expirationDate: Date.now() / 1_000 + maxAge,
      });
    })().finally(() => { login = null; });
    return login;
  }

  return { openSession, stop };
}
