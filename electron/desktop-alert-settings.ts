import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';

export function updateDesktopAlertSettings(file: string, contents: string, settings: Readonly<Record<string, string>>) {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const original = contents.split(/\r?\n/).filter((line) => {
    const key = /^\s*(?:export\s+)?([A-Z_]+)\s*=/.exec(line)?.[1];
    return !key || !Object.hasOwn(settings, key);
  }).join(newline).trimEnd();
  const values = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
  const updated = [...(original ? [original] : []), ...values, ''].join(newline);
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, updated, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}
