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
    // Not 'Không phát hiện': that is a finding, and a stopped camera has not
    // looked. Clearing a danger readout to an all-clear is the one direction
    // this reset must never take.
    "setKnifeState('Chưa quét')",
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
  // The standalone knife detector still exists; it moved out of the page's ORT
  // session set and into its own worker, so these are its landmarks now.
  // It is offered the frame captured with this sample (or the same instant at
  // the stream's own resolution) plus the regions to scan.
  assert.match(pageSource, /knifeClient\.offer\(knifeSource,[\s\S]{0,400}planKnifeRegions\(/);
  assert.match(pageSource, /filterKnifeDetections\(/);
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

test('trạng thái dao đi qua policy fail-closed, không tự chế chuỗi', () => {
  // "Không phát hiện" is a measurement. Only a detector that ran and found
  // nothing has made one, and describeKnifeState() is where that rule lives —
  // app/knife-worker-policy.test.ts covers every branch of it.
  assert.match(pageSource, /setKnifeState\(describeKnifeState\(\{/);
  assert.match(pageSource, /hasFreshResult: knifeAssessedRef\.current/);
  // The page must not reintroduce an all-clear of its own next to it.
  const call = pageSource.match(/setKnifeState\(describeKnifeState\(\{[\s\S]{0,300}?\}\)\);/);
  assert.ok(call, 'setKnifeState phải gọi describeKnifeState');
  assert.doesNotMatch(call![0], /'Không phát hiện'/);
});

test('model dao không bao giờ vào runtime chính', () => {
  const workerSource = readFileSync(new URL('./knife-worker.ts', import.meta.url), 'utf8');
  // The worker is the only knife path, and it is wasm-only by construction:
  // importing the webgpu entry would put the model back in a runtime that
  // shares a WebAssembly heap with a GPU backend, which is what corrupted the
  // page once already.
  assert.match(workerSource, /import\('onnxruntime-web\/wasm'\)/);
  assert.doesNotMatch(workerSource, /onnxruntime-web\/webgpu/);
  assert.match(workerSource, /executionProviders: \['wasm'\]/);
  assert.doesNotMatch(workerSource, /'webgpu'/);
  // And the page's own optional-model loader must not fetch it back in.
  const opens = pageSource.indexOf('async function loadOptionalModels(');
  assert.notEqual(opens, -1);
  const body = pageSource.slice(opens, pageSource.indexOf('\n  }', opens));
  assert.doesNotMatch(body, /'knife'/, 'knife phải do worker sở hữu, không nạp vào session chính');
});

test('worker dao hỏng không được kéo theo pipeline chính', () => {
  const clientSource = readFileSync(new URL('./knife-client.ts', import.meta.url), 'utf8');
  // Every failure path ends in the detector reporting itself unavailable.
  assert.match(clientSource, /this\.status = 'failed'/);
  assert.match(clientSource, /planKnifeRestart\(/);
  // Spawning is guarded, so a bundler that cannot produce a module worker
  // leaves the camera running instead of throwing into startCamera().
  assert.match(clientSource, /catch \(reason\)[\s\S]{0,200}this\.status = 'failed'/);
});

test('dừng camera phải huỷ worker dao và bỏ kết quả cũ', () => {
  assert.match(pageSource, /knifeClientRef\.current\?\.stop\(\);[\s\S]{0,120}knifeClientRef\.current = null;/);
  const clientSource = readFileSync(new URL('./knife-client.ts', import.meta.url), 'utf8');
  const stop = clientSource.slice(clientSource.indexOf('  stop(): void {'));
  assert.match(stop, /this\.accepted = null;/, 'kết quả của lượt cũ phải bị bỏ');
  assert.match(stop, /this\.teardownWorker\(\)/);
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
  assert.match(body, /if \(trackersClearedRef\.current\) return false;/);
  assert.match(body, /trackersClearedRef\.current = true;/);
  assert.match(body, /return true;/);
  // And the flag must be cleared again where evidence resumes accumulating,
  // or the first real reset after a recovery would be skipped too.
  assert.match(pageSource, /trackersClearedRef\.current = false;[\s\S]{0,200}stabilizePostureDetections\(/);
});

test('camera dừng thì hàng dao không được đọc như đã kiểm tra xong', () => {
  // Found by stopping the camera during a production soak: the knife row still
  // read "Không phát hiện" while nothing was running. Every other readout
  // clears to "Chưa quét"; this one claimed a measurement instead.
  assert.doesNotMatch(pageSource, /setKnifeState\('Không phát hiện'\)/);
  assert.doesNotMatch(pageSource, /useState\('Không phát hiện'\)/);
});
