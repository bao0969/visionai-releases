import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readAvcCodec } from './desktop-camera.ts';

/** Real bytes lifted from fragmented MP4 that FFmpeg produced with the exact
 * flags electron/rtsp.ts passes. Each window is the avcC box size field, the
 * box name, and the configuration record that follows it. Using captured
 * output rather than a hand-built box is the point: the thing under test is
 * whether the scan finds the record where FFmpeg actually puts it. */
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

// libx264 -preset ultrafast -tune zerolatency, which settles on baseline.
const CONSTRAINED_BASELINE = '0000002f617663430142c01effe100186742c01e';
// libx264 -profile:v high, which is what an IP camera normally emits.
const HIGH = '00000035617663430164001fffe1001a6764001f';

test('đọc đúng profile Constrained Baseline từ init segment thật', () => {
  assert.equal(readAvcCodec(bytes(CONSTRAINED_BASELINE)), 'avc1.42c01e');
});

test('đọc đúng profile High từ init segment thật', () => {
  // 64 = High, 1f = level 3.1. Declaring baseline here would make Chromium
  // reject every frame a High-profile camera sends.
  assert.equal(readAvcCodec(bytes(HIGH)), 'avc1.64001f');
});

test('tìm được avcC kể cả khi nằm sâu trong đệm', () => {
  const đệm = new Uint8Array(600);
  đệm.set(bytes(HIGH), 500);
  assert.equal(readAvcCodec(đệm), 'avc1.64001f');
});

test('không có avcC thì trả null để bên gọi chờ thêm dữ liệu', () => {
  assert.equal(readAvcCodec(new Uint8Array(256)), null);
  // 'avcD' - ba byte đầu trùng nhưng không phải box cần tìm.
  assert.equal(readAvcCodec(bytes('61766344010164001f')), null);
});

test('avcC bị cắt cụt cuối đệm không được đọc byte rác', () => {
  // Chỉ có tên box, chưa tới phần cấu hình. Nếu hàm đọc bừa thì sẽ dựng ra
  // một chuỗi codec sai, và Chromium sẽ từ chối toàn bộ luồng sau đó.
  assert.equal(readAvcCodec(bytes('61766343')), null);
  assert.equal(readAvcCodec(bytes('6176634301')), null);
});
