import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { describeMonitorStatus } from './monitor-status.ts';

const pageSource = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');

const base = { running: false, loading: false, error: '', feedStalled: false };

test('the dashboard reads one of four states, never "safe"', () => {
  assert.deepEqual(describeMonitorStatus(base), { state: 'idle', label: 'Chưa chạy' });
  assert.deepEqual(describeMonitorStatus({ ...base, loading: true }), { state: 'preparing', label: 'Đang chuẩn bị' });
  assert.deepEqual(describeMonitorStatus({ ...base, running: true }), { state: 'monitoring', label: 'Đang giám sát' });
  assert.deepEqual(describeMonitorStatus({ ...base, error: 'Không mở được camera.' }), { state: 'fault', label: 'Lỗi' });
});

test('a running stream that stopped delivering frames is a fault, not monitoring', () => {
  // A frozen stream keeps `running` true; only the frame clock knows it stalled.
  assert.equal(describeMonitorStatus({ ...base, running: true, feedStalled: true }).state, 'fault');
  assert.equal(describeMonitorStatus({ ...base, running: true, feedStalled: true }).label, 'Mất tín hiệu');
  // Stalled has no meaning without a stream: a stopped camera is just idle.
  assert.equal(describeMonitorStatus({ ...base, feedStalled: true }).state, 'idle');
});

test('an engine rebuild stops claiming monitoring until the required models are ready', () => {
  // recoverInferenceEngine() tears down the current run with stopCamera(false),
  // so React's running state can remain true while startCamera() reloads models.
  const beforeFailure = { ...base, running: true };
  assert.equal(describeMonitorStatus(beforeFailure).state, 'monitoring');
  assert.deepEqual(describeMonitorStatus({ ...beforeFailure, loading: true }), {
    state: 'preparing', label: 'Đang chuẩn bị',
  });
  // A stale-frame reading from the old run must not mask the new startup either.
  assert.equal(describeMonitorStatus({ ...beforeFailure, loading: true, feedStalled: true }).state, 'preparing');
  assert.equal(describeMonitorStatus(beforeFailure).state, 'monitoring');
  assert.equal(describeMonitorStatus({ ...base, error: 'Không tải lại được model.' }).state, 'fault');
});

test('the dashboard derives feed stalls from the frame clock and clears them on stop', () => {
  assert.match(pageSource, /setFeedStalled\(sample\.status === 'stale' \|\| sample\.status === 'unusable'\)/);
  assert.match(pageSource, /function resetDetectionState\(\)[\s\S]{0,400}setFeedStalled\(false\)/);
  assert.match(pageSource, /describeMonitorStatus\(\{ running, loading, error, feedStalled \}\)/);
});

test('before any camera has run, the danger readout states what is unavailable, not an all-clear', () => {
  assert.match(pageSource, /useState\(unavailableBehaviorSummary\)/);
  assert.doesNotMatch(pageSource, /useState\('An toàn'\)/);
});
