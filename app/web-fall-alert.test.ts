import assert from 'node:assert/strict';
import test from 'node:test';
import { fallTrialAlert, newFallEvents } from './web-fall-alert.ts';
import type { ActionShadowSummary } from '../lib/ai/action-shadow.ts';

const summary = (falling: number, recent: ActionShadowSummary['recent']): ActionShadowSummary => ({
  poseRuns: 10, posesSeen: 10, targets: ['falling', 'running'], thresholds: { fighting: 0.5, falling: 0.95, running: 0.8 },
  windowsScored: 5, monitoredSeconds: 4, flaggedWindows: { fighting: 0, falling: falling, running: 0 },
  events: { fighting: 0, falling, running: 0 }, recent, medianRunGapS: 0.4,
});
const fall = (startedAt: number, trackIds = [3]) => ({ kind: 'falling' as const, startedAt, trackIds, peak: 0.97, windows: 2 });
const run = (startedAt: number) => ({ kind: 'running' as const, startedAt, trackIds: [1], peak: 0.9, windows: 3 });

test('each counted fall is alerted once, running never', () => {
  let cursor = { count: 0 };
  let step = newFallEvents(summary(0, [run(1)]), cursor);
  assert.equal(step.events.length, 0);
  step = newFallEvents(summary(1, [run(1), fall(2)]), step.cursor);
  assert.deepEqual(step.events.map((e) => e.startedAt), [2]);
  step = newFallEvents(summary(1, [run(1), fall(2)]), step.cursor);
  assert.equal(step.events.length, 0, 'the same event is not sent again');
  step = newFallEvents(summary(3, [fall(2), fall(5), run(6), fall(7)]), step.cursor);
  assert.deepEqual(step.events.map((e) => e.startedAt), [5, 7]);
  cursor = step.cursor;
  assert.equal(newFallEvents(null, cursor).events.length, 0);
});

test('a trial fall alert says it is a trial, keeps the track for identity and cites the model', () => {
  const alert = fallTrialAlert(fall(9, [4, 6]), { frameId: 12, mediaTime: 3.5, captureTime: 1000 }, 'e64e85fabab77b5280f05c9d');
  assert.equal(alert.trackId, 4);
  assert.equal(alert.level, 'danger');
  assert.match(alert.label, /thử nghiệm, cần kiểm tra/);
  assert.equal(alert.modelVersion, 'action-shadow:e64e85fabab7');
  assert.equal(alert.behavior, 'fall_trial');
});
