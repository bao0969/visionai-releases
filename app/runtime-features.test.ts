import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runtimeFeaturesFromEnvironment } from './runtime-features.ts';

test('optional modules default off; pose and the owner action trial default on', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({}), {
    activeLearning: false,
    modelLab: false,
    videoSearch: false,
    voiceAi: false,
    wifiSensing: false,
    posePosture: true,
    actionShadow: true,
  });
});

test('pose posture turns off only on an explicit negative', () => {
  for (const value of ['off', '0', 'false', 'NO', ' off ']) {
    assert.equal(runtimeFeaturesFromEnvironment({ posePosture: value }).posePosture, false, value);
  }
  for (const value of ['on', 'true', '', 'shadow', 'enabled']) {
    assert.equal(runtimeFeaturesFromEnvironment({ posePosture: value }).posePosture, true, value);
  }
});

test('each optional feature must be explicitly enabled', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({
    activeLearning: 'true',
    modelLab: '1',
    videoSearch: 'yes',
    voiceAi: 'on',
    wifiSensing: 'TRUE',
    posePosture: 'on',
  }), {
    activeLearning: true,
    modelLab: true,
    videoSearch: true,
    voiceAi: true,
    wifiSensing: true,
    posePosture: true,
    actionShadow: true,
  });
});

test('ambiguous or negative values stay disabled', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({
    activeLearning: 'false',
    modelLab: '0',
    videoSearch: 'enabled',
    voiceAi: 'off',
    wifiSensing: ' true later ',
  }), {
    activeLearning: false,
    modelLab: false,
    videoSearch: false,
    voiceAi: false,
    wifiSensing: false,
    posePosture: true,
    actionShadow: true,
  });
});

test('action camera trial defaults on, can be disabled, and never runs without pose', () => {
  assert.equal(runtimeFeaturesFromEnvironment({}).actionShadow, true);
  for (const value of ['false', '0', 'NO', 'off']) {
    assert.equal(runtimeFeaturesFromEnvironment({ actionShadow: value }).actionShadow, false, value);
  }
  assert.equal(runtimeFeaturesFromEnvironment({ actionShadow: 'on' }).actionShadow, true);
  assert.equal(runtimeFeaturesFromEnvironment({ actionShadow: 'on', posePosture: 'off' }).actionShadow, false);
});

test('Active Learning không được bật ngầm ở bất kỳ đâu trong bản build', () => {
  // The operator has said the model must not learn on its own. The flag is the
  // only way to turn it on, so nothing in the shipped source may default it to
  // enabled — a literal "true" next to the flag name would do exactly that.
  const source = readFileSync(new URL('./runtime-features.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /activeLearning:\s*(true|'1'|"1")/);
  // And the default really is off, read through the public API rather than by
  // inspecting the string.
  assert.equal(runtimeFeaturesFromEnvironment({}).activeLearning, false);
});

test('pose chỉ khởi động khi cờ bật, và chỉ đến tư thế qua bộ ổn định', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  assert.match(page, /if \(RUNTIME_FEATURES\.posePosture\)\s*\{\s*poseClientRef\.current = new PoseClient/);
  assert.match(page, /poseClientRef\.current\?\.resetObservations\(\)/);
  assert.match(page, /poseClientRef\.current\?\.offer\([\s\S]{0,350}selectPoseTargets/);
  // The only route from pose to a posture claim is the stabilizer's lookup.
  assert.match(page, /stabilizePostureDetections\([\s\S]{0,200}verdictFor/);
  assert.equal(runtimeFeaturesFromEnvironment({ posePosture: 'off' }).posePosture, false);
});

test('action shadow starts only behind its flag and has no route to alerts', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  assert.match(page, /if \(RUNTIME_FEATURES\.actionShadow && actionTrialEnabled\)\s*\{\s*actionShadowRef\.current = new ActionShadowClient/);
  // The decision and behaviour engines are where alerts come from; neither may
  // know the shadow exists.
  for (const file of ['../lib/ai/decision-engine.ts', '../lib/ai/behavior-engine.ts', './behavior.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /action-shadow|action-model|actionShadow/, file);
  }
  const shadow = readFileSync(new URL('../lib/ai/action-shadow.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(shadow, /fetch\(|localStorage|indexedDB|sendBeacon|telegram/i);
});
