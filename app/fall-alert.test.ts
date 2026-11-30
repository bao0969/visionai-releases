import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionTrialSnapshot } from './action-shadow-client.ts';
import { confirmedFallAlert } from './fall-alert.ts';
import type { FrameObservation } from '../lib/ai/decision-engine.ts';

const trial: ActionTrialSnapshot = {
  status: 'ready', error: null, fallPreview: false, fallModel: 'v1',
  fallConfirmations: [{ episode: 1, trackId: 3, captureTimeMs: 9_500, probability: 0.9 }],
  scores: [{
    trackId: 3, captureTimeMs: 9_500, probabilities: { falling: 0.9, running: 0.08, fighting: 0.02 },
    detected: ['falling'], pending: [], checks: {},
  }],
  summary: {
    poseRuns: 8, posesSeen: 8, targets: ['falling'], thresholds: { falling: 0.85, running: 0.8, fighting: 1 },
    windowsScored: 2, monitoredSeconds: 3, flaggedWindows: { falling: 1, running: 0, fighting: 0 },
    events: { falling: 1, running: 0, fighting: 0 },
    recent: [{ kind: 'falling', startedAt: 4_000, trackIds: [3], peak: 0.9, windows: 1 }],
    medianRunGapS: 0.4,
  },
};

const observation: FrameObservation = {
  cameraId: 'test-camera', frame: { status: 'fresh', frameId: 4, mediaTime: 12, captureTime: 10_000, frozenForMs: 0, discontinuity: false },
  quality: { compromised: false, reason: 'ok' }, people: [{ trackId: 3, detectionScore: 0.9, posture: 'unknown', postureAgreement: 0 }],
  phones: [], knives: [], intrusionTrackIds: [], intrusionEntries: [], zoneEnabled: false, modelVersion: 'test', configVersion: '1',
};

test('fall notices require a fresh confirmed pose on the same visible track and are emitted once per trial episode', () => {
  assert.equal(confirmedFallAlert({ ...trial, fallPreview: true }, observation, 0), null);
  // The fall-only v2 candidate is display only.
  assert.equal(confirmedFallAlert({ ...trial, fallModel: 'v2' }, observation, 0), null);
  const result = confirmedFallAlert(trial, observation, 0);
  assert.equal(result?.event.behavior, 'falling');
  assert.equal(result?.event.trackId, 3);
  assert.equal(result?.event.frameId, 4);
  assert.equal(result?.event.reminder, false);
  assert.equal(confirmedFallAlert(trial, observation, result!.episode), null);
  assert.equal(confirmedFallAlert(trial, { ...observation, people: [] }, 0), null);
  assert.equal(confirmedFallAlert(trial, { ...observation, frame: { ...observation.frame, captureTime: 12_000 } }, 0), null);
  assert.equal(confirmedFallAlert(trial, { ...observation, frame: { ...observation.frame, captureTime: 9_400 } }, 0), null);
  assert.equal(confirmedFallAlert(trial, { ...observation, frame: { ...observation.frame, discontinuity: true } }, 0), null);
  const runningOnly: ActionTrialSnapshot = { ...trial, fallConfirmations: [], scores: [{ ...trial.scores[0], detected: ['running'] }] };
  assert.equal(confirmedFallAlert(runningOnly, observation, 0), null);
  assert.equal(confirmedFallAlert({ ...trial, fallConfirmations: [{ ...trial.fallConfirmations[0], episode: 0 }] }, observation, 0), null);
});

test('a newer unconfirmed pose does not hide the fall the camera already confirmed', () => {
  const nextPose = {
    ...trial,
    scores: [{ ...trial.scores[0], captureTimeMs: 9_900, detected: [],
      probabilities: { falling: 0.1, running: 0.08, fighting: 0.02 } }],
  };
  const result = confirmedFallAlert(nextPose, observation, 0);
  assert.equal(result?.event.trackId, 3);
  assert.equal(result?.event.confidence, 0.9);
});
