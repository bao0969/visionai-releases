import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isAppleMobileWebKit, isWasmMemoryRefusal } from './apple-mobile.ts';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

test('iPhone counts whichever browser app it is, since all of them are WebKit', () => {
  assert.equal(isAppleMobileWebKit({ userAgent: IPHONE_SAFARI, platform: 'iPhone', maxTouchPoints: 5 }), true);
  assert.equal(isAppleMobileWebKit({ userAgent: IPHONE_CHROME, platform: 'iPhone', maxTouchPoints: 5 }), true);
});

test('iPad asking for the desktop site is told apart from a Mac by its touch points', () => {
  assert.equal(isAppleMobileWebKit({ userAgent: MAC_SAFARI, platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isAppleMobileWebKit({ userAgent: MAC_SAFARI, platform: 'MacIntel', maxTouchPoints: 0 }), false);
});

test('Android and a missing navigator keep the normal runtime', () => {
  assert.equal(isAppleMobileWebKit({ userAgent: ANDROID_CHROME, platform: 'Linux armv8l', maxTouchPoints: 5 }), false);
  assert.equal(isAppleMobileWebKit(undefined), false);
});

test('WebKit and Emscripten memory refusals are recognised, other failures are not', () => {
  assert.equal(isWasmMemoryRefusal(new RangeError('Out of memory')), true);
  assert.equal(isWasmMemoryRefusal(new RangeError('WebAssembly.Memory(): could not allocate memory')), true);
  assert.equal(isWasmMemoryRefusal(new Error('Aborted(). Build with -sASSERTIONS for more info. failed to allocate')), true);
  assert.equal(isWasmMemoryRefusal(new RangeError('Invalid array length')), false);
  assert.equal(isWasmMemoryRefusal(new Error('memory access out of bounds')), false);
  assert.equal(isWasmMemoryRefusal(new Error('Không tải được model (404).')), false);
});

test('the dashboard keeps one ONNX Runtime on iPhone/iPad and retries a failed WebGPU start on CPU', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  const visionBase = readFileSync(new URL('./vision-base.ts', import.meta.url), 'utf8');
  // The knife model joins the page's runtime there instead of starting a second one.
  assert.match(page, /const knifeInPage = isAppleMobileWebKit\(navigator\);/);
  assert.match(page, /transport: \(\) => new InPageKnifeTransport\(pageOrt, ortLockRef\.current\)/);
  assert.match(visionBase, /crossOriginIsolated && !isAppleMobileWebKit\(globalThis\.navigator\)/);
  assert.match(page, /webGpuDisabledRef\.current = true;\s+preferWebGpu = false;\s+preferWebGpuRef\.current = false;\s+await loadRequiredModels\(\);/);
});

test('the detection overlay is stacked above the video, which iOS Safari composites on top otherwise', () => {
  const css = readFileSync(new URL('./globals.css', import.meta.url), 'utf8');
  const rule = (selector: string) => css.match(new RegExp(`\\${selector} \\{([^}]*)\\}`))?.[1] ?? '';
  const zIndex = (body: string) => Number(body.match(/z-index: (-?\d+)/)?.[1]);
  for (const selector of ['.source-video', '.camera-canvas']) assert.match(rule(selector), /position: relative/);
  assert.ok(zIndex(rule('.camera-canvas')) > zIndex(rule('.source-video')));
});
