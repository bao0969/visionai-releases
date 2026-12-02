// Runs the packaged VisionAI local server (resources/visionai-local) on a test
// port with its own data folder and a generated test password, so the packaged
// app can be tried while the operator's installed VisionAI keeps port 41732.
// Usage: node run-server.mjs <visionai-local dir> <data dir> <port>
import { spawn } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [directory, dataPath, port] = process.argv.slice(2);
mkdirSync(dataPath, { recursive: true });
const password = randomBytes(24).toString('base64url');
writeFileSync(join(dataPath, 'test-password.txt'), password); // test-only credential for this throwaway profile
const salt = randomBytes(18);
const hash = pbkdf2Sync(password, salt, 210_000, 32, 'sha256');
const env = {
  ...process.env,
  PORT: port,
  HOSTNAME: '127.0.0.1',
  VISIONAI_DESKTOP_LOOPBACK: '1',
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
// No alert channel and no cloud database in the test profile.
for (const key of Object.keys(env)) {
  if (/^(TELEGRAM_|ZALO_|MESSENGER_|TWILIO_|TURSO_|IMOU_|OPENAI_|VERCEL|NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)/.test(key)) delete env[key];
}
const child = spawn(join(directory, 'node.exe'), [join(directory, 'desktop-host.cjs')], {
  cwd: directory, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
});
child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGINT', () => child.disconnect());
console.log(`server pid ${child.pid} on http://127.0.0.1:${port}`);
