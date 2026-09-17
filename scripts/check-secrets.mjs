import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const findings = [];

/**
 * Values that are documentation or fixtures rather than credentials.
 *
 * The repo already had this convention in one place: the RTSP detector excludes
 * the Vietnamese placeholder `matkhau`. Generalized here because the detectors
 * below match a credential by the name of the field it sits in, and the tests
 * that prove redaction works have to write a token-shaped value down to redact
 * it. Excluding a self-describing fixture is not a hole — a real token does not
 * contain the word "example", and the JWT and database-URL detectors match on
 * the credential's own shape, so they never consult this list.
 *
 * `${` covers a template interpolation: the secret is in the variable, and the
 * variable is what the assignment scanner and the shape detectors look at.
 */
const PLACEHOLDER_VALUE = /matkhau|example|placeholder|dummy|fake|redacted|sample|sensitive|abcdef|changeme|secret-value|your[-_]|my[-_]|xxx|\.{3}|\$\{|<[a-z]/i;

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
  // A Turso auth token is a JWT, and it is the one credential in this project
  // that grants direct write access to production data. The assignment scanner
  // below only sees it in `NAME=value` form; a JWT pasted into a script,
  // a config file, a test fixture or a committed log slipped through entirely.
  // Three base64url segments with the `alg`/`typ` header shape, which is
  // specific enough not to fire on ordinary base64 blobs.
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  // libsql:// is the Turso protocol; the other two cover a managed Postgres or
  // MySQL URL, none of which the `credentialed HTTP URL` detector matches.
  ['credentialed database URL', /\b(?:libsql|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss)::?\/\/[^\s/:@]+:[^\s/@]+@/i],
  // Turso hands out `libsql://…?authToken=…`; a query-string credential is not
  // caught by any userinfo pattern.
  ['auth token in URL query', /[?&](?:auth_?token|access_?token|api_?key|apikey|token|secret)=([^\s&"'`]{8,})/i, 1],
  // Supabase's current key format. `sb_secret_` is the service role key, which
  // bypasses row-level security entirely.
  ['Supabase key', /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe secret key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}\b/],
  // The camera credentials this project actually handles, in the ONVIF/Imou
  // shapes that are not URLs: `password: "..."` inside a committed config or
  // captured request body.
  ['inline camera credential', /\b(?:rtsp_?pass(?:word)?|camera_?pass(?:word)?|onvif_?pass(?:word)?|imou_?app_?secret)\s*[:=]\s*["']([^"'\s]{4,})["']/i, 1],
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

  for (const [type, pattern, valueGroup] of detectors) {
    // A detector that names a capture group matches on the field name, so the
    // value decides whether this is a credential or a fixture. Scan every match
    // rather than the first: one placeholder earlier in the file must not excuse
    // a real secret later in it.
    if (valueGroup === undefined) {
      if (pattern.test(text)) record(path, type);
      continue;
    }
    const scan = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    for (const match of text.matchAll(scan)) {
      const value = match[valueGroup];
      if (value && !PLACEHOLDER_VALUE.test(value)) {
        record(path, type);
        break;
      }
    }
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
