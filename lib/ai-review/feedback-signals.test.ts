import assert from 'node:assert/strict';
import test from 'node:test';
import {
  behaviorFromAlertLabel,
  detectionGroupForBehavior,
  rejectionsFromAlerts,
  summarizeRejections,
  DEFAULT_FEEDBACK_WINDOWS,
  type OperatorRejection,
} from './feedback-signals.ts';
import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  evaluateFrame,
  type BehaviorEvent,
  type FrameObservation,
} from '../ai/decision-engine.ts';

const NOW = Date.parse('2026-09-18T12:00:00.000Z');
const minutes = (count: number) => count * 60_000;

function rejection(overrides: Partial<OperatorRejection> = {}): OperatorRejection {
  return {
    cameraId: 'camera-1',
    behavior: 'knife_holder',
    label: 'Nguy hiểm: người #3 đang cầm dao',
    occurredAtMs: NOW - minutes(1),
    ...overrides,
  };
}

/* -- the join ----------------------------------------------------------- */

test('only object behaviours map to a detection group', () => {
  assert.equal(detectionGroupForBehavior('knife_holder'), 'knife');
  assert.equal(detectionGroupForBehavior('sitting_phone'), 'phone');
  // Person-count rules and frame statistics are not evidence about an object
  // model, so they map to nothing rather than being forced onto some group.
  assert.equal(detectionGroupForBehavior('intrusion'), null);
  assert.equal(detectionGroupForBehavior('crowd'), null);
  assert.equal(detectionGroupForBehavior('camera_quality'), null);
  assert.equal(detectionGroupForBehavior(null), null);
  assert.equal(detectionGroupForBehavior('something_new'), null);
});

/**
 * The label matcher is checked against labels the real decision engine
 * produces, not against a copy of its templates. If someone rewords an alert,
 * this fails rather than silently returning null for ever.
 */
function labelsFromRealEngine(): Map<string, string> {
  const base = (captureTime: number, overrides: Partial<FrameObservation>): FrameObservation => ({
    cameraId: 'camera-1',
    frame: { status: 'fresh', frameId: captureTime, mediaTime: captureTime / 1000, captureTime, frozenForMs: 0, discontinuity: false },
    quality: { compromised: false, reason: 'ok' },
    people: [], phones: [], knives: [], intrusionTrackIds: [], intrusionEntries: [],
    zoneEnabled: true, modelVersion: 'coco@sha256:abc', configVersion: 'cfg-1',
    ...overrides,
  });
  const person = (trackId: number, posture: 'sitting' | 'standing') =>
    ({ trackId, detectionScore: 0.9, posture, postureAgreement: 1 });

  const scenes: FrameObservation[] = [];
  for (let step = 0; step <= 12; step += 1) {
    const captureTime = step * 500;
    scenes.push(base(captureTime, {
      people: [person(3, 'sitting'), person(4, 'standing'), person(5, 'standing'), person(6, 'standing')],
      knives: [{ score: 0.8, association: 'held_candidate', ownerTrackId: 4, evidenceKey: 'knife-a' }],
      phones: [{ score: 0.7, association: 'held_candidate', ownerTrackId: 3 }],
      intrusionTrackIds: [5],
    }));
  }
  // A compromised frame, run through its own state so the quality label appears.
  scenes.push(base(7_000, { quality: { compromised: true, reason: 'too-dark' } }));
  scenes.push(base(12_000, { quality: { compromised: true, reason: 'too-dark' } }));

  let state = createDecisionState();
  const events: BehaviorEvent[] = [];
  for (const scene of scenes) {
    const result = evaluateFrame(state, scene, DEFAULT_DECISION_OPTIONS);
    state = result.state;
    events.push(...result.decision.events);
  }
  const labels = new Map<string, string>();
  for (const event of events) if (!labels.has(event.behavior)) labels.set(event.behavior, event.label);
  return labels;
}

test('the label matcher recovers the behaviour the decision engine actually wrote', () => {
  const labels = labelsFromRealEngine();
  // Guard the guard: if the engine stopped emitting these, the assertions below
  // would pass vacuously.
  for (const behavior of ['knife_holder', 'sitting_phone', 'intrusion', 'crowd', 'camera_quality']) {
    assert.ok(labels.has(behavior), `the engine emitted no ${behavior} event to check against`);
  }
  for (const [behavior, label] of labels) {
    assert.equal(behaviorFromAlertLabel(label), behavior, `label "${label}" did not map back to ${behavior}`);
  }
});

test('an unrecognised label maps to nothing rather than guessing', () => {
  assert.equal(behaviorFromAlertLabel('Một cảnh báo hoàn toàn mới'), null);
  assert.equal(behaviorFromAlertLabel(''), null);
});

/* -- windows and counting ----------------------------------------------- */

test('no rejections is no signal', () => {
  const signals = summarizeRejections([], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.size, 0);
  assert.equal(signals.sameIncident.size, 0);
});

test('a fresh rejection marks the same incident and counts toward the pattern', () => {
  const signals = summarizeRejections([rejection()], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.get('knife'), 1);
  assert.ok(signals.sameIncident.has('knife'));
});

test('an older rejection still counts as a pattern but is not the same incident', () => {
  const signals = summarizeRejections([
    rejection({ occurredAtMs: NOW - minutes(30) }),
    rejection({ occurredAtMs: NOW - minutes(45) }),
  ], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.get('knife'), 2);
  assert.equal(signals.sameIncident.has('knife'), false);
});

test('rejections older than the pattern window are forgotten', () => {
  const stale = NOW - DEFAULT_FEEDBACK_WINDOWS.patternWindowMs - 1;
  const signals = summarizeRejections([rejection({ occurredAtMs: stale })], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.size, 0);
});

test('a rejection stamped in the future is a clock problem, not a signal', () => {
  const signals = summarizeRejections([rejection({ occurredAtMs: NOW + minutes(5) })], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.size, 0);
});

test('rejections are scoped to their own camera', () => {
  // A knife false positive in a dim stairwell says nothing about a lit lobby,
  // and pooling would let one bad install flood every other camera's queue.
  const rejections = [rejection({ cameraId: 'camera-2' }), rejection({ cameraId: 'camera-2' })];
  assert.equal(summarizeRejections(rejections, 'camera-1', NOW).recentFalseAlarms.size, 0);
  assert.equal(summarizeRejections(rejections, 'camera-2', NOW).recentFalseAlarms.get('knife'), 2);
  // Case and padding are not identity.
  assert.equal(summarizeRejections(rejections, ' CAMERA-2 ', NOW).recentFalseAlarms.get('knife'), 2);
});

test('each group is counted separately', () => {
  const signals = summarizeRejections([
    rejection({ behavior: 'knife_holder' }),
    rejection({ behavior: 'sitting_phone' }),
    rejection({ behavior: 'sitting_phone' }),
    rejection({ behavior: 'crowd' }),
  ], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.get('knife'), 1);
  assert.equal(signals.recentFalseAlarms.get('phone'), 2);
  assert.equal(signals.recentFalseAlarms.size, 2, 'crowd maps to no group and must not appear');
});

test('a record with no behaviour falls back to its label', () => {
  // Records restored from the server carry no `evidence`, so without the
  // fallback every rejection made before a reload would be thrown away.
  const signals = summarizeRejections([
    rejection({ behavior: null, label: 'Nguy hiểm: người #3 đang cầm dao' }),
    rejection({ behavior: undefined, label: 'Cảnh báo ngồi cầm điện thoại · người #2' }),
  ], 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.get('knife'), 1);
  assert.equal(signals.recentFalseAlarms.get('phone'), 1);
});

/* -- reading the alert history ------------------------------------------ */

test('only a "wrong" verdict is a rejection', () => {
  const alerts = [
    { label: 'Nguy hiểm: người #3 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:59:00.000Z', feedback: { verdict: 'wrong' } },
    { label: 'Nguy hiểm: người #4 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:58:00.000Z', feedback: { verdict: 'correct' } },
    // "I could not tell" is not a vote against the model.
    { label: 'Nguy hiểm: người #5 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:57:00.000Z', feedback: { verdict: 'unsure' } },
    { label: 'Nguy hiểm: người #6 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:56:00.000Z' },
  ];
  const rejections = rejectionsFromAlerts(alerts);
  assert.equal(rejections.length, 1);
  assert.equal(rejections[0].label, 'Nguy hiểm: người #3 đang cầm dao');
});

test('an alert with no usable timestamp is skipped rather than dated now', () => {
  assert.deepEqual(rejectionsFromAlerts([
    { label: 'Nguy hiểm: người #3 đang cầm dao', cameraId: 'camera-1', feedback: { verdict: 'wrong' } },
    { label: 'Nguy hiểm: người #3 đang cầm dao', cameraId: 'camera-1', occurredAt: 'hôm qua', feedback: { verdict: 'wrong' } },
  ]), []);
});

test('the behaviour is preferred over the label when the record still has it', () => {
  const [parsed] = rejectionsFromAlerts([{
    label: 'một nhãn đã bị đổi chữ',
    cameraId: 'camera-1',
    occurredAt: '2026-09-18T11:59:00.000Z',
    evidence: { behavior: 'knife_holder' },
    feedback: { verdict: 'wrong' },
  }]);
  assert.equal(parsed.behavior, 'knife_holder');
  assert.equal(summarizeRejections([parsed], 'camera-1', NOW).recentFalseAlarms.get('knife'), 1);
});

test('an alert with no camera is attributed to the default camera, not to all of them', () => {
  const [parsed] = rejectionsFromAlerts([{
    label: 'Nguy hiểm: người #3 đang cầm dao',
    occurredAt: '2026-09-18T11:59:00.000Z',
    feedback: { verdict: 'wrong' },
  }]);
  assert.equal(parsed.cameraId, 'default');
  assert.equal(summarizeRejections([parsed], 'camera-1', NOW).recentFalseAlarms.size, 0);
  assert.equal(summarizeRejections([parsed], 'default', NOW).recentFalseAlarms.get('knife'), 1);
});

test('end to end: a history of rejections becomes a per-camera signal', () => {
  const alerts = [
    { label: 'Nguy hiểm: người #3 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:59:30.000Z', feedback: { verdict: 'wrong' } },
    { label: 'Nguy hiểm: người #4 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:20:00.000Z', feedback: { verdict: 'wrong' } },
    { label: 'Cảnh báo đông người: ít nhất 5 người', cameraId: 'camera-1', occurredAt: '2026-09-18T11:50:00.000Z', feedback: { verdict: 'wrong' } },
  ];
  const signals = summarizeRejections(rejectionsFromAlerts(alerts), 'camera-1', NOW);
  assert.equal(signals.recentFalseAlarms.get('knife'), 2, 'two knife rejections is a pattern');
  assert.ok(signals.sameIncident.has('knife'), 'the 30-second-old one is the same incident');
  assert.equal(signals.recentFalseAlarms.has('phone'), false);
});
