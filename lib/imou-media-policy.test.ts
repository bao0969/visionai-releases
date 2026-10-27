import assert from 'node:assert/strict';
import test from 'node:test';
import { FALLBACK_MEDIA_TYPE, IMOU_MEDIA_TIMEOUT_MS, isMediaTimeout, safeMediaContentType } from './imou-media-policy.ts';

test('kiểu media thật của luồng HLS được giữ, bỏ tham số', () => {
  assert.equal(safeMediaContentType('video/MP2T'), 'video/mp2t');
  assert.equal(safeMediaContentType('video/mp4; codecs="avc1.42E01E"'), 'video/mp4');
  assert.equal(safeMediaContentType('audio/aac'), 'audio/aac');
  assert.equal(safeMediaContentType('application/octet-stream'), 'application/octet-stream');
});

test('nội dung chủ động hoặc lạ không bao giờ được phục vụ nguyên kiểu ở origin này', () => {
  for (const type of [
    'text/html', 'text/html; charset=utf-8', 'TEXT/HTML', 'image/svg+xml', 'application/xhtml+xml',
    'text/javascript', 'application/javascript', 'application/json', 'text/xml', 'application/pdf',
    'multipart/x-mixed-replace; boundary=x', 'video/mp2t, text/html', '', '   ',
  ]) {
    assert.equal(safeMediaContentType(type), FALLBACK_MEDIA_TYPE, type);
  }
  assert.equal(safeMediaContentType(null), FALLBACK_MEDIA_TYPE);
  assert.equal(safeMediaContentType(undefined), FALLBACK_MEDIA_TYPE);
});

test('hạn chờ có giới hạn và nhận ra lỗi hết giờ của AbortSignal', async () => {
  assert.ok(IMOU_MEDIA_TIMEOUT_MS > 0 && IMOU_MEDIA_TIMEOUT_MS <= 30_000);
  const signal = AbortSignal.timeout(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(isMediaTimeout(signal.reason), true);
  assert.equal(isMediaTimeout(new DOMException('aborted', 'AbortError')), true);
  assert.equal(isMediaTimeout(new TypeError('fetch failed')), false);
  assert.equal(isMediaTimeout('TimeoutError'), false);
  assert.equal(isMediaTimeout(null), false);
});
