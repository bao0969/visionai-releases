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

test('dừng camera hoặc bật thất bại không được để lại số đo của lượt trước', () => {
  // Found by running the app: after stopping the camera, and again after an
  // Imou start failed with 502, the dashboard still showed "12.4 FPS", backend
  // "WebGPU" and the previous run's posture/phone/knife/quality readings —
  // directly under the headline saying it could not start. Both paths land in
  // resetDetectionState(), so that is where the readouts are cleared and where
  // this test looks.
  const opens = pageSource.indexOf('function resetDetectionState() {');
  assert.notEqual(opens, -1, 'resetDetectionState() not found');
  const closes = pageSource.indexOf('\n  }', opens);
  const body = pageSource.slice(opens, closes);
  for (const setter of [
    "setBackend('Chưa khởi động')",
    'setFps(0)',
    "setPostureState('Chưa quét')",
    "setPhoneState('Chưa quét')",
    "setKnifeState('Không phát hiện')",
    "setCameraQualityState('Chưa quét')",
    "setFrameState('Chưa quét')",
  ]) {
    assert.ok(body.includes(setter), `resetDetectionState() must clear ${setter}`);
  }
  // dangerState is intentionally not in that list: it only ever holds
  // unavailableBehaviorSummary(), which stays true with no camera running.
  assert.doesNotMatch(body, /setDangerState\(/);
  // The failed-start path must keep routing through stopCamera, or none of the
  // above runs when a start throws.
  // The window is proximity, not a budget: it says "still inside the same catch
  // block", and the block grew when the reasons behind it were written down.
  assert.match(pageSource, /stopCamera\(false\);[\s\S]{0,1600}describeStartFailure\(/);
  // And it must clear the run state on the way. stopCamera(false) deliberately
  // leaves the messaging alone so the catch can write its own, which used to
  // leave `running` set: the engine rebuild calls startCamera() while running is
  // already true, so a failed rebuild left the dashboard showing "ĐANG CHẠY" and
  // a "Dừng camera" button over zero models, no video and no inference.
  assert.match(pageSource, /stopCamera\(false\);[\s\S]{0,700}setRunning\(false\);[\s\S]{0,1200}describeStartFailure\(/);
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

test('không có session dao thì không được báo "Không phát hiện"', () => {
  // "Không phát hiện" is a finding. A detector that never ran has not made one,
  // and the knife model is now deliberately skipped on a WebGPU runtime, so this
  // is the path a real deployment takes rather than an edge case.
  // The reporting call site, not the one in resetDetectionState() that seeds the
  // idle text before any camera has run.
  const match = pageSource.match(/setKnifeState\((\s*sessionsRef\.current\.knife[\s\S]{0,400}?)\);/);
  assert.ok(match, 'setKnifeState phải quyết định dựa trên việc có session dao hay không');
  const body = match![1];
  // The detection detail may only be reached when a session exists.
  assert.match(body, /sessionsRef\.current\.knife\s*\n?\s*\?\s*decision\.behaviors\.knife_holder\.detail/);
  // Both session-less outcomes say unavailable rather than all-clear.
  assert.match(body, /Không khả dụng · model chưa tải được/);
  assert.match(body, /Không khả dụng · không đánh giá được trên máy này/);
});

test('model dao không được nạp vào runtime WebGPU', () => {
  assert.match(pageSource, /knifeModelLoadable\(preferWebGpu\)/);
});

test('video bị pause phải được thử play lại theo mức, không chỉ theo sự kiện', () => {
  // Found on production: the element sat paused at readyState 4 on a visible,
  // focused page for over a minute with no play/pause event, scoring no frames,
  // while a manual play() resumed it immediately. `play()` had rejected during a
  // stream rebuild; the element was already paused, so neither the 'pause'
  // listener nor 'visibilitychange' could ever fire again.
  const opens = pageSource.indexOf('function keepPlaying(');
  assert.notEqual(opens, -1, 'keepPlaying() not found');
  const body = pageSource.slice(opens, pageSource.indexOf('\n  }', opens));
  assert.match(body, /setInterval\(resume, RESUME_CHECK_MS\)/, 'phải có level check định kỳ');
  assert.match(body, /clearInterval\(resumeTimer\)/, 'và phải dọn timer khi cleanup');
  // The throttle must survive, or the level check becomes a spin.
  assert.match(body, /lastAttempt < 1_000/);
  // The level check must not fire on a hidden page either.
  assert.match(body, /visibilityState !== 'visible'/);
});

test('reset tracker lặp lại khi không còn gì để xoá là no-op', () => {
  // A paused stream reset the trackers on every loop cycle — 541 times in 150
  // seconds — because only fresh frames contribute evidence but every non-fresh
  // frame asked for a reset.
  const opens = pageSource.indexOf('function resetTemporalTrackers(');
  assert.notEqual(opens, -1);
  const body = pageSource.slice(opens, pageSource.indexOf('\n  }', opens));
  assert.match(body, /if \(trackersClearedRef\.current\) return;/);
  assert.match(body, /trackersClearedRef\.current = true;/);
  // And the flag must be cleared again where evidence resumes accumulating,
  // or the first real reset after a recovery would be skipped too.
  assert.match(pageSource, /trackersClearedRef\.current = false;[\s\S]{0,200}stabilizePostureDetections\(/);
});
