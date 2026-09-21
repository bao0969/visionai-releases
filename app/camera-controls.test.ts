import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./camera-controls.tsx', import.meta.url), 'utf8');

test('nguồn Imou không hiển thị nhầm tên webcam cục bộ', () => {
  assert.match(source, /videoSource === 'imou'/);
  assert.match(source, /Camera Imou đã cấu hình/);
  assert.match(source, /aria-label="Nguồn camera Imou"/);
});

test('tiến độ model dùng tổng số khả dụng thay vì hard-code toàn manifest', () => {
  assert.match(source, /totalModels \?\? '—'/);
  assert.doesNotMatch(source, /\/5 đã tải/);
});
