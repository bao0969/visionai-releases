import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreRecognitionTrial, trialSignalQuality, type RecognitionTrial, type TrialObservation } from './wifi-recognition-trial.ts';

const observation = (at: number, presence: boolean, state: TrialObservation['state'] = presence ? 'PRESENCE' : 'NO PRESENCE'): TrialObservation => ({
  updatedAt: at, sensedAt: at, presence, state, calibrated: true, motion: state === 'MOTION' ? 0.5 : 0, emptyReferenceAt: 1000,
});
const trial = (): RecognitionTrial => ({ version: 1, device: 'esp-000000000000', startedAt: 1000, endedAt: 300000,
  truthSource: 'operator', marks: [], observations: [], batches: [] });

test('the two-minute occupancy hold cannot pass a stationary-person trial', () => {
  const run = trial(); run.marks = [{ at: 1000, truth: 'still' }];
  run.observations = [observation(20000, true), observation(120000, true), observation(132000, false)];
  const result = scoreRecognitionTrial(run);
  assert.deepEqual(result.byTruth.still, { samples: 1, positive: 0 });
  assert.equal(result.stillRecall, 0);
  assert.equal(result.complete, false);
});

test('counts false presence and actual MOTION, rejects repeats, unlabelled transitions and unusable data', () => {
  const run = trial(); run.marks = [{ at: 1000, truth: 'empty' }, { at: 50000, truth: 'unknown' }, { at: 70000, truth: 'walking' }];
  run.observations = [observation(15000, true), observation(15000, true), observation(20000, false),
    observation(25000, false, 'SIGNAL LOST'), observation(55000, true), observation(72000, true, 'MOTION'),
    observation(85000, true), observation(90000, true, 'MOTION')];
  const result = scoreRecognitionTrial(run);
  assert.equal(result.falsePresence, 0.5);
  assert.equal(result.walkingRecall, 0.5, 'held presence is not evidence of walking');
  assert.equal(result.unusable, 1);
  assert.equal(result.independentValidation, false);
});

test('reports transport holes instead of giving a confident score on missing CSI', () => {
  const run = trial();
  const frame = (seq: number, timeMs: number) => JSON.stringify({ type: 'csi_features', protocolVersion: 1,
    seq, timeMs, csiPackets: seq, windowPackets: 8, dropped: 0, rssi: -55, channel: 10, csiLen: 512,
    amplitude: [500, 600, 700, 800], jitter: 0.02 });
  run.batches = [{ id: 1, receivedAt: 10000, lines: [frame(1, 1000), frame(2, 1200), frame(2, 1200), frame(40, 9000)] }];
  assert.deepEqual(trialSignalQuality(run), { reports: 3, longestGapMs: 7800, coverage: 200 / 8000 });
});

test('a retried post of older reports adds neither reports nor coverage', () => {
  const run = trial();
  const frame = (seq: number, timeMs: number) => JSON.stringify({ type: 'csi_features', protocolVersion: 1,
    seq, timeMs, csiPackets: seq, windowPackets: 8, dropped: 0, rssi: -55, channel: 10, csiLen: 512,
    amplitude: [500, 600, 700, 800], jitter: 0.02 });
  const first = [frame(1, 1000), frame(2, 1200), frame(3, 1400)];
  run.batches = [{ id: 1, receivedAt: 10000, lines: first }, { id: 2, receivedAt: 12000, lines: [frame(4, 1600)] },
    { id: 3, receivedAt: 14000, lines: first }, { id: 4, receivedAt: 16000, lines: [frame(5, 1800)] }];
  assert.deepEqual(trialSignalQuality(run), { reports: 5, longestGapMs: 0, coverage: 1 });
});

test('a reboot without a boot id still starts a new run of reports', () => {
  const run = trial();
  const frame = (seq: number, timeMs: number) => JSON.stringify({ type: 'csi_features', protocolVersion: 1,
    seq, timeMs, csiPackets: seq, windowPackets: 8, dropped: 0, rssi: -55, channel: 10, csiLen: 512,
    amplitude: [500, 600, 700, 800], jitter: 0.02 });
  run.batches = [{ id: 1, receivedAt: 10000, lines: [frame(50, 60000), frame(51, 60200)] },
    { id: 2, receivedAt: 20000, lines: [frame(1, 900), frame(2, 1100)] }];
  assert.deepEqual(trialSignalQuality(run), { reports: 4, longestGapMs: 0, coverage: 1 });
});

test('a delayed post is labelled at its board report time, not its arrival in the next activity', () => {
  const run = trial(); run.marks = [{ at: 1000, truth: 'empty' }, { at: 70000, truth: 'walking' }];
  run.observations = [{ ...observation(50000, true), updatedAt: 90000 }];
  const score = scoreRecognitionTrial(run);
  assert.equal(score.byTruth.empty.positive, 1);
  assert.equal(score.byTruth.walking.samples, 0);
});

test('background office activity is never labelled empty or proof of an isolated stationary person', () => {
  const run = trial(); run.marks = [{ at: 1000, truth: 'background' }];
  run.observations = [observation(15000, true, 'MOTION')];
  const score = scoreRecognitionTrial(run);
  assert.equal(score.backgroundMotion, 1);
  assert.equal(score.falsePresence, null);
  assert.equal(score.stationaryPersonIsolated, false);
  assert.equal(score.complete, false);
});
