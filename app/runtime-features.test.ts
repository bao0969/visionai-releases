import assert from 'node:assert/strict';
import test from 'node:test';
import { runtimeFeaturesFromEnvironment } from './runtime-features.ts';

test('optional runtime features default to disabled', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({}), {
    activeLearning: false,
    modelLab: false,
    videoSearch: false,
    voiceAi: false,
    wifiSensing: false,
  });
});

test('each optional feature must be explicitly enabled', () => {
  assert.deepEqual(runtimeFeaturesFromEnvironment({
    activeLearning: 'true',
    modelLab: '1',
    videoSearch: 'yes',
    voiceAi: 'on',
    wifiSensing: 'TRUE',
  }), {
    activeLearning: true,
    modelLab: true,
    videoSearch: true,
    voiceAi: true,
    wifiSensing: true,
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
  });
});
