import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

/**
 * Closing the VisionAI window showed "A JavaScript error occurred in the main
 * process — TypeError: Object has been destroyed", and closing it while the UI
 * was still loading showed "Không mở được VisionAI — Object has been destroyed"
 * and exited. Both came from touching a window Electron had already destroyed:
 * reading `.webContents` on a destroyed BrowserWindow throws, and while Windows
 * closes a window its page is destroyed before the window itself.
 * main.ts needs Electron to run, so these checks read its source.
 */

function mainSource() {
  for (const dir of [process.cwd(), join(process.cwd(), 'electron')]) {
    const file = join(dir, 'main.ts');
    if (existsSync(file) && existsSync(join(dir, 'build-config.test.ts'))) return readFileSync(file, 'utf8');
  }
  throw new Error('Không tìm thấy electron/main.ts từ thư mục làm việc hiện tại.');
}

const code = mainSource()
  .replace(/\r\n/g, '\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

test('main window webContents is never read without a destroyed check', () => {
  assert.doesNotMatch(code, /mainWindow\?\.webContents/);
  assert.match(code, /function liveMainContents\(\)\s*\{[\s\S]*?isDestroyed\(\)[\s\S]*?\}/);
});

test("the 'closed' handler forgets the window before any cleanup", () => {
  const closed = code.match(/window\.on\('closed',\s*\(\)\s*=>\s*\{([\s\S]*?)\n\s*\}\);/);
  assert.ok(closed, "không tìm thấy handler window.on('closed')");
  const body = closed[1];
  const forget = body.indexOf('mainWindow = null');
  assert.ok(forget >= 0, 'handler closed phải đặt mainWindow = null');
  for (const cleanup of ['stopAllStreams()', 'setWebcamSource(null)']) {
    const at = body.indexOf(cleanup);
    if (at >= 0) assert.ok(forget < at, `mainWindow phải được đặt null trước ${cleanup}`);
  }
});

test('closing the window while it loads is not a startup failure', () => {
  // Without these guards the failed load ran showFallback -> window.loadURL on
  // the destroyed window, the throw escaped createWindow and startup failed.
  assert.match(code, /const windowGone = \(\) => window\.isDestroyed\(\) \|\| window\.webContents\.isDestroyed\(\);/);

  const fallback = code.match(/const showFallback = \(description: string\) => \{([\s\S]*?)\n {2}\};/);
  assert.ok(fallback, 'không tìm thấy showFallback');
  const guard = fallback[1].indexOf('windowGone()');
  const load = fallback[1].indexOf('window.loadURL(');
  assert.ok(guard >= 0 && load >= 0 && guard < load, 'showFallback phải kiểm tra windowGone() trước loadURL');

  const loadCatch = code.match(/await window\.loadURL\(APP_URL\);\s*\} catch \(error\) \{([\s\S]*?)\n {2}\}/);
  assert.ok(loadCatch, 'không tìm thấy catch của loadURL(APP_URL)');
  assert.match(loadCatch[1], /if \(windowGone\(\)\) return window;[\s\S]*showFallback/);
});

test('the phone-webcam demand listener, when present, goes through liveMainContents', () => {
  if (!code.includes('setWebcamDemandListener(')) return;
  assert.match(code, /setWebcamDemandListener\(\(demand\)\s*=>\s*\{\s*liveMainContents\(\)\?\.send\('mobile-webcam:demand', demand\);/);
});
