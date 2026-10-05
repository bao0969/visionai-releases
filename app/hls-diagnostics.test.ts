import assert from 'node:assert/strict';
import test from 'node:test';
import { createHlsDiagnostics, describeHlsDiagnostics, recordHlsIssue } from './hls-diagnostics.ts';

test('unknown error payload cannot leak URLs into diagnostics', () => {
  const state = createHlsDiagnostics();
  recordHlsIssue(state, { type: 'https://private.example/?token=secret', details: 'https://private.example/?token=secret' });
  assert.equal(state.other, 1);
  assert.equal(state.nonfatal, 1);
  assert.ok(!describeHlsDiagnostics(state, 0).includes('secret'));
});
test('buffer recovery events are distinguished from append and parsing failures', () => {
  const state = createHlsDiagnostics();
  for (const details of ['bufferStalledError', 'bufferNudgeOnStall', 'bufferSeekOverHole', 'bufferAppendError', 'bufferAppendingError', 'fragParsingError', 'unknown']) {
    recordHlsIssue(state, { type: 'mediaError', details });
  }
  assert.deepEqual([state.stalled, state.nudged, state.seekHole, state.append, state.parsing, state.detailOther], [1, 1, 1, 2, 1, 1]);
  assert.equal(state.nonfatal, 7);
});
test('fatal and nonfatal categories remain separately counted', () => {
  const state = createHlsDiagnostics();
  recordHlsIssue(state, { fatal: true, type: 'networkError' });
  recordHlsIssue(state, { fatal: false, type: 'mediaError' });
  assert.deepEqual([state.fatal, state.nonfatal, state.network, state.media], [1, 1, 1, 1]);
});
test('fragment age uses monotonic time and handles missing or future timestamp', () => {
  const state = createHlsDiagnostics();
  assert.match(describeHlsDiagnostics(state, 100), /chưa có/);
  state.lastFragmentAt = 100;
  assert.match(describeHlsDiagnostics(state, 1600), /1.5s/);
  assert.match(describeHlsDiagnostics(state, 0), /0.0s/);
});
