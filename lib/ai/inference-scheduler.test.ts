import assert from 'node:assert/strict';
import test from 'node:test';

import {
  secondaryInferencePolicy,
  secondaryScanDue,
  updateInferenceEwma,
} from './inference-scheduler.ts';

test('GTX-class WebGPU keeps optional work modest when the primary pass is fast', () => {
  const knife = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 75,
    group: 'knife',
    candidateActive: false,
  });
  const phone = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 75,
    group: 'phoneFallback',
    candidateActive: false,
  });

  assert.equal(knife.profile, 'fast-webgpu');
  assert.equal(knife.minIntervalMs, 600);
  assert.equal(phone.minIntervalMs, 450);
});

test('slower WebGPU automatically backs off optional scans', () => {
  const balanced = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 130,
    group: 'knife',
    candidateActive: false,
  });
  const slow = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 220,
    group: 'knife',
    candidateActive: false,
  });

  assert.equal(balanced.profile, 'balanced-webgpu');
  assert.equal(slow.profile, 'slow-webgpu');
  assert.ok(slow.minIntervalMs > balanced.minIntervalMs);
});

test('CPU fallback is throttled more aggressively than WebGPU', () => {
  const gpu = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 130,
    group: 'knife',
    candidateActive: false,
  });
  const cpu = secondaryInferencePolicy({
    backend: 'CPU',
    primaryInferenceMs: 300,
    group: 'knife',
    candidateActive: false,
  });

  assert.equal(cpu.profile, 'cpu');
  assert.ok(cpu.minIntervalMs > gpu.minIntervalMs);
});

test('candidate boost never fakes temporal evidence by reusing a cached scan', () => {
  const policy = secondaryInferencePolicy({
    backend: 'CPU',
    primaryInferenceMs: 800,
    group: 'knife',
    candidateActive: true,
  });

  assert.equal(policy.profile, 'candidate-boost');
  assert.equal(policy.minIntervalMs, 0);
  assert.equal(secondaryScanDue(1_001, 1_000, policy), true);
});

test('secondaryScanDue waits for the configured interval and resets on clock anomalies', () => {
  const policy = secondaryInferencePolicy({
    backend: 'WebGPU',
    primaryInferenceMs: 75,
    group: 'knife',
    candidateActive: false,
  });

  assert.equal(secondaryScanDue(1_500, 1_000, policy), false);
  assert.equal(secondaryScanDue(1_600, 1_000, policy), true);
  assert.equal(secondaryScanDue(900, 1_000, policy), true);
  assert.equal(secondaryScanDue(1_000, 0, policy), true);
});

test('EWMA smooths noisy timings and ignores invalid samples', () => {
  assert.equal(updateInferenceEwma(0, 100), 100);
  assert.equal(updateInferenceEwma(100, 200), 125);
  assert.equal(updateInferenceEwma(125, Number.NaN), 125);
  assert.equal(updateInferenceEwma(125, -5), 125);
});
