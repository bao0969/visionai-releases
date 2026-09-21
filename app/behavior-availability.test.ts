import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pageSource = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
const decisionSource = readFileSync(new URL('../lib/ai/decision-engine.ts', import.meta.url), 'utf8');
// The capability chips moved out of the page with the side column; the
// invariant is that the dashboard still says which behaviours are dead, not
// which file the markup sits in.
const rulesSource = readFileSync(new URL('./capability-rules-panel.tsx', import.meta.url), 'utf8');
const behaviorSource = readFileSync(new URL('./behavior.ts', import.meta.url), 'utf8');

test('production page không fetch hoặc chạy missing weapon model', () => {
  assert.doesNotMatch(pageSource, /ensureModel\(\s*['"]weapon['"]/);
  assert.doesNotMatch(pageSource, /runModel\([\s\S]{0,120}sessionsRef\.current\.weapon/);
});

test('production page hiển thị trạng thái unavailable explicit và không quảng bá behavior chết như đang bảo vệ', () => {
  assert.match(pageSource, /unavailableBehaviorSummary\(\)/);
  assert.match(rulesSource, /Đấm \/ tát \/ bạo lực · không khả dụng/);
  assert.match(rulesSource, /Cầm vũ khí · không khả dụng/);
  assert.match(rulesSource, /Che mặt · chưa có detector/);
  assert.doesNotMatch(rulesSource, /<span>Dao \/ súng<\/span>/);
  assert.doesNotMatch(pageSource, /<span>Dao \/ súng<\/span>/);
});

test('ngưỡng đông người trên màn hình là ngưỡng thật sự kích hoạt cảnh báo', () => {
  // There used to be two constants: CROWD_PERSON_THRESHOLD in app/behavior.ts,
  // which the UI showed, and crowdPersonThreshold in DEFAULT_DECISION_OPTIONS,
  // which the engine evaluated. Both were 4 and nothing kept them in step, so
  // the screen could have promised a threshold no alert used. There is now one
  // constant, and this test fails if a second one comes back.
  assert.match(rulesSource, /DEFAULT_DECISION_OPTIONS\.crowdPersonThreshold/);
  assert.doesNotMatch(rulesSource, /CROWD_PERSON_THRESHOLD/);
  assert.doesNotMatch(pageSource, /CROWD_PERSON_THRESHOLD/);
  assert.doesNotMatch(behaviorSource, /CROWD_PERSON_THRESHOLD|CROWD_CONFIRM_MS|CAMERA_QUALITY_CONFIRM_MS/);
  assert.match(decisionSource, /crowdPersonThreshold: \d/);
});

test('historical schema và standalone knife path vẫn còn', () => {
  assert.match(pageSource, /\['knife', 'model dao'\]/);
  assert.match(pageSource, /sessionsRef\.current\.knife/);
  // The alert label moved out of the page when the decision logic was extracted
  // into lib/ai/decision-engine.ts so live and replay share one implementation.
  // The invariant being guarded is that a held-knife candidate still produces a
  // danger-level event, not which file the string sits in.
  assert.match(decisionSource, /behavior: 'knife_holder'/);
  assert.match(decisionSource, /level: 'danger'/);
  assert.match(decisionSource, /đang cầm dao/);
});

test('engine quyết định không có nhánh cho hành vi đã tắt có chủ đích', () => {
  // Punch/slap/violence depend on the nine-class weapon model, whose binary has
  // never existed on disk. The decision engine must not synthesise them from
  // geometry, so its behaviour union stays limited to what a real model backs.
  assert.match(decisionSource, /export type BehaviorKind = ([^;]+);/);
  const [, union] = decisionSource.match(/export type BehaviorKind = ([^;]+);/) ?? [];
  assert.deepEqual(
    (union ?? '').split('|').map((part) => part.trim().replace(/'/g, '')).filter(Boolean).sort(),
    ['camera_quality', 'crowd', 'intrusion', 'knife_holder', 'sitting_phone'],
  );
});
