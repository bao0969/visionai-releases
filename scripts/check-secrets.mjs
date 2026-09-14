import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const findings = [];

const detectors = [
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['OpenAI-style secret', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Telegram bot token', /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/],
  // Documentation and tests use an obvious Vietnamese placeholder word for the
  // password. Exclude only that fixture shape; credential-bearing RTSP URLs with
  // any non-placeholder password are still rejected.
  ['credentialed RTSP URL', /rtsps?:\/\/[^\s/:@]+:(?![^\s/@]*matkhau)[^\s/@]+@/i],
  ['credentialed HTTP URL', /https?:\/\/[^\s/:@]+:[^\s/@]+@/i],
  ['sensitive NEXT_PUBLIC variable', /\bNEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|AUTH_KEY|API_KEY)[A-Z0-9_]*\b/],
];

const sensitiveEnvNames = new Set([
  'VISIONAI_SESSION_SECRET',
  'VISIONAI_PASSWORD_HASH',
  'IMOU_APP_SECRET',
  'TURSO_AUTH_TOKEN',
  'TELEGRAM_BOT_TOKEN',
]);

function record(path, type) {
  findings.push({ path, type });
}

function scanSensitiveAssignments(path, text) {
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !sensitiveEnvNames.has(match[1])) continue;
    // Strip an unquoted trailing comment first, matching the documentation and
    // dotenv convention used in this repo. The scanner still flags every actual
    // non-empty credential value.
    const value = match[2]
      .replace(/\s+#.*$/, '')
      .replace(/^['"]|['"]$/g, '')
      .trim();
    // Ellipsis is documentation syntax, not a credential value.
    if (value && value !== '...') record(path, `non-empty ${match[1]} assignment`);
  }
}

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

for (const path of tracked) {
  let size = 0;
  try { size = statSync(path).size; } catch { continue; }
  if (size === 0 || size > MAX_TEXT_FILE_BYTES) continue;

  let buffer;
  try { buffer = readFileSync(path); } catch { continue; }
  if (buffer.includes(0)) continue;
  const text = buffer.toString('utf8');

  for (const [type, pattern] of detectors) {
    if (pattern.test(text)) record(path, type);
  }
  scanSensitiveAssignments(path, text);
}

if (findings.length) {
  console.error(`Secret leak guard failed with ${findings.length} finding(s).`);
  for (const finding of findings) {
    // Never print the matched line/value: CI logs must not become another leak.
    console.error(`- ${finding.path}: ${finding.type}`);
  }
  process.exit(1);
}

console.log(`Secret leak guard passed (${tracked.length} tracked files checked; binary/large files skipped).`);
