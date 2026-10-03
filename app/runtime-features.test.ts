import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runtimeFeaturesFromEnvironment } from './runtime-features.ts';

test('optional runtime features default to disabled; pose posture defaults on', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({}), {
    activeLearning: false,
    modelLab: false,
    videoSearch: false,
    voiceAi: false,
    wifiSensing: false,
    posePosture: true,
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
  });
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
