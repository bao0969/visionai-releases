import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pageSource = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');

test('production page không fetch hoặc chạy missing weapon model', () => {
  assert.doesNotMatch(pageSource, /ensureModel\(\s*['"]weapon['"]/);
  assert.doesNotMatch(pageSource, /runModel\([\s\S]{0,120}sessionsRef\.current\.weapon/);
});

test('production page hiển thị trạng thái unavailable explicit và không quảng bá behavior chết như đang bảo vệ', () => {
  assert.match(pageSource, /unavailableBehaviorSummary\(\)/);
  assert.match(pageSource, /Đấm \/ tát \/ bạo lực · không khả dụng/);
  assert.match(pageSource, /Cầm vũ khí · không khả dụng/);
  assert.match(pageSource, /Che mặt · chưa có detector/);
  assert.doesNotMatch(pageSource, /<span>Dao \/ súng<\/span>/);
});

test('historical schema và standalone knife path vẫn còn', () => {
  assert.match(pageSource, /\['knife', 'model dao'\]/);
  assert.match(pageSource, /saveAlert\(['"]Nguy hiểm: người đang cầm dao['"]/);
});
