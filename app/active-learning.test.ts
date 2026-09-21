import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectFromFrame,
  createActiveLearningState,
  describeObjectPredictions,
  submitCandidates,
  type FrameCollectionInput,
} from './active-learning.ts';
import type { Detection } from './vision-base.ts';
import { rejectionsFromAlerts, summarizeRejections } from '../lib/ai-review/feedback-signals.ts';

function box(overrides: Partial<Detection> = {}): Detection {
  return {
    x1: 100, y1: 100, x2: 200, y2: 200,
    score: 0.5, classId: 0, label: 'knife', group: 'knife',
    ...overrides,
  } as Detection;
}

function frame(overrides: Partial<FrameCollectionInput> = {}): FrameCollectionInput {
  return {
    cameraId: 'camera-1',
    sourceType: 'rtsp',
    capturedAtMs: 0,
    capturedAt: '2026-09-18T08:00:00.000Z',
    modelVersion: 'coco@sha256:abcd',
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
    predictions: [],
    ...overrides,
  };
}

test('only the requested groups become predictions', () => {
  const described = describeObjectPredictions({
    detections: [box({ group: 'knife' }), box({ group: 'posture', label: 'person' }), box({ group: 'phone', label: 'phone' })],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45, phone: 0.22 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  // People are excluded: the most numerous class and the least informative per
  // sample.
  assert.deepEqual(described.map((item) => item.model), ['knife', 'phone']);
  assert.equal(described[0].threshold, 0.45);
  assert.equal(described[1].threshold, 0.22);
});

test('the area ratio is the box against the frame', () => {
  const [described] = describeObjectPredictions({
    detections: [box({ x1: 0, y1: 0, x2: 128, y2: 72 })],
    groups: ['knife'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  assert.ok(Math.abs((described.objectAreaRatio ?? 0) - 0.01) < 1e-9);
});

test('occlusion and disagreement are measured from the other object boxes', () => {
  const knife = box({ group: 'knife', label: 'knife' });
  // A phone box covering the same pixels: two models claiming one object.
  const phone = box({ group: 'phone', label: 'phone', x1: 95, y1: 95, x2: 205, y2: 205 });
  const [described] = describeObjectPredictions({
    detections: [knife, phone],
    // Both groups, as app/page.tsx passes them: a peer has to be a candidate
    // group to count as a rival claim.
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45, phone: 0.22 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  assert.equal(described.occlusionRatio, 1);
  assert.deepEqual([...(described.modelLabels ?? [])], ['knife', 'phone']);
});

test('a person holding an object is not disagreement and not occlusion', () => {
  // Regression. A person's box contains the knife they are holding, so
  // intersection/knifeArea is 1.0. Comparing against every detection made every
  // held knife both `model_disagreement` ("person" read as a rival claim) and
  // `occluded_object` (containment read as occlusion) — on the exact samples
  // this collector is pointed at.
  const person = box({ group: 'posture', label: 'person', x1: 300, y1: 100, x2: 500, y2: 600 });
  // Large enough not to be a small object in its own right, so this test is
  // about containment and nothing else.
  const knife = box({ group: 'knife', label: 'knife', x1: 340, y1: 250, x2: 480, y2: 390, score: 0.9 });
  const [described] = describeObjectPredictions({
    detections: [person, knife],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  assert.equal(described.occlusionRatio, 0);
  assert.equal(described.modelLabels, undefined);

  // End to end: a confident, ordinary held knife is not worth collecting.
  const result = collectFromFrame(createActiveLearningState(), frame({ predictions: [described] }));
  assert.deepEqual(result.requests, []);
});

test('a small held object is still collected, for the reason that is actually true', () => {
  // The companion to the test above: fixing the false reasons must not suppress
  // the real one. The knife benchmark contains zero small instances, so a small
  // box is the case no measurement covers — held or not.
  const person = box({ group: 'posture', label: 'person', x1: 300, y1: 100, x2: 500, y2: 600 });
  const knife = box({ group: 'knife', label: 'knife', x1: 380, y1: 300, x2: 420, y2: 340, score: 0.9 });
  const [described] = describeObjectPredictions({
    detections: [person, knife],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  const result = collectFromFrame(createActiveLearningState(), frame({ predictions: [described] }));
  assert.equal(result.requests.length, 1);
  assert.deepEqual([...result.requests[0].hardExampleReasons], ['small_object']);
});

test('an untracked object keeps one identity as it moves across the frame', () => {
  // Regression. Only posture detections carry a track id, so every phone and
  // knife falls back to the evidence key. With the box position in that key, a
  // moving object was a new subject every frame: neither the cooldown nor the
  // per-key cap applied, and only the global cap eventually stopped it.
  let state = createActiveLearningState();
  let collected = 0;
  const keys = new Set<string>();
  for (let index = 0; index < 300; index += 1) {
    const moving = box({ x1: 380 + index * 0.5, y1: 300, x2: 420 + index * 0.5, y2: 340, score: 0.47 });
    const predictions = describeObjectPredictions({
      detections: [moving],
      groups: ['knife', 'phone'],
      thresholds: { knife: 0.45 },
      frameWidth: 1280,
      frameHeight: 720,
      frameQuality: 'ok',
    });
    assert.equal(predictions[0].trackId, null, 'object detections carry no track id');
    const result = collectFromFrame(state, frame({ capturedAtMs: index * 100, predictions }));
    state = result.state;
    collected += result.requests.length;
    for (const request of result.requests) keys.add(request.dedupKey);
  }
  assert.ok(collected <= 4, `thirty seconds of one drifting knife produced ${collected} samples`);
  assert.ok(keys.size <= 2, `one object produced ${keys.size} identities`);
});

test('a lone box reports no disagreement and no occlusion', () => {
  const [described] = describeObjectPredictions({
    detections: [box()],
    groups: ['knife'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  assert.equal(described.occlusionRatio, 0);
  assert.equal(described.modelLabels, undefined);
});

test('an operator rejection reaches the selector as a reason', () => {
  // The loop this whole pipeline exists to close: the operator says "sai", and
  // the next detections of that kind on that camera become worth looking at.
  const signals = summarizeRejections(rejectionsFromAlerts([
    { label: 'Nguy hiểm: người #3 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:59:30.000Z', feedback: { verdict: 'wrong' } },
    { label: 'Nguy hiểm: người #4 đang cầm dao', cameraId: 'camera-1', occurredAt: '2026-09-18T11:20:00.000Z', feedback: { verdict: 'wrong' } },
  ]), 'camera-1', Date.parse('2026-09-18T12:00:00.000Z'));

  const [described] = describeObjectPredictions({
    // Big and confident: without the feedback there is nothing to collect here.
    detections: [box({ x1: 300, y1: 300, x2: 500, y2: 500, score: 0.95 })],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
    ...signals,
  });
  assert.equal(described.operatorFalseAlarm, true);
  assert.equal(described.recentFalseAlarms, 2);

  const result = collectFromFrame(createActiveLearningState(), frame({ predictions: [described] }));
  assert.equal(result.requests.length, 1);
  assert.deepEqual([...result.requests[0].hardExampleReasons], ['user_false_alarm', 'repeated_false_positive']);
});

test('a rejection of one group does not make another group suspect', () => {
  const signals = summarizeRejections(rejectionsFromAlerts([
    { label: 'Cảnh báo ngồi cầm điện thoại · người #2', cameraId: 'camera-1', occurredAt: '2026-09-18T11:59:30.000Z', feedback: { verdict: 'wrong' } },
  ]), 'camera-1', Date.parse('2026-09-18T12:00:00.000Z'));

  const described = describeObjectPredictions({
    detections: [
      box({ group: 'knife', label: 'Dao', x1: 300, y1: 300, x2: 500, y2: 500, score: 0.95 }),
      box({ group: 'phone', label: 'cell phone', x1: 700, y1: 300, x2: 900, y2: 500, score: 0.95 }),
    ],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45, phone: 0.22 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
    ...signals,
  });
  const knife = described.find((item) => item.model === 'knife');
  const phone = described.find((item) => item.model === 'phone');
  assert.equal(knife?.operatorFalseAlarm, undefined, 'a phone complaint is not evidence about the knife model');
  assert.equal(phone?.operatorFalseAlarm, true);
});

test('with no operator feedback the collector behaves exactly as before', () => {
  const described = describeObjectPredictions({
    detections: [box({ x1: 300, y1: 300, x2: 500, y2: 500, score: 0.95 })],
    groups: ['knife', 'phone'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
    ...summarizeRejections([], 'camera-1', Date.now()),
  });
  assert.equal(described[0].operatorFalseAlarm, undefined);
  assert.equal(described[0].recentFalseAlarms, undefined);
  assert.deepEqual(collectFromFrame(createActiveLearningState(), frame({ predictions: described })).requests, []);
});

test('signals nothing measures are never supplied', () => {
  const [described] = describeObjectPredictions({
    detections: [box()],
    groups: ['knife'],
    thresholds: { knife: 0.45 },
    frameWidth: 1280,
    frameHeight: 720,
    frameQuality: 'ok',
  });
  // No temporal tracker for unlabelled objects, and no abnormal-posture model is
  // loaded. Absent means "not measured", not "false".
  assert.equal(described.transient, undefined);
  assert.equal(described.posture, undefined);
  assert.equal(described.operatorFalseAlarm, undefined);
});

test('an unremarkable frame produces no requests at all', () => {
  const result = collectFromFrame(createActiveLearningState(), frame({
    predictions: [{ model: 'knife', label: 'knife', confidence: 0.95, threshold: 0.45, trackId: 1 }],
  }));
  assert.deepEqual(result.requests, []);
});

test('a selected prediction becomes one request carrying its provenance', () => {
  const result = collectFromFrame(createActiveLearningState(), frame({
    predictions: [{ model: 'knife', label: 'knife', confidence: 0.47, threshold: 0.45, trackId: 1 }],
  }));
  assert.equal(result.requests.length, 1);
  const [request] = result.requests;
  assert.equal(request.prediction.modelVersion, 'coco@sha256:abcd');
  assert.equal(request.prediction.threshold, 0.45);
  assert.ok(request.hardExampleReasons.includes('near_threshold'));
  assert.ok(request.priority > 0);
  assert.ok(request.dedupKey.includes('camera-1'));
  assert.equal(request.environment.frameWidth, 1280);
  assert.equal(request.environment.trackId, 1);
});

test('a degraded frame records the quality it was captured under', () => {
  const result = collectFromFrame(createActiveLearningState(), frame({
    frameQuality: 'too-dark',
    predictions: [{
      model: 'knife', label: 'knife', confidence: 0.9, threshold: 0.45, trackId: 1, frameQuality: 'too-dark',
    }],
  }));
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].environment.cameraQuality, 'too-dark');
  assert.ok(result.requests[0].hardExampleReasons.includes('poor_lighting'));
});

test('one sustained incident does not produce one request per frame', () => {
  let state = createActiveLearningState();
  let requests = 0;
  for (let index = 0; index < 300; index += 1) {
    const result = collectFromFrame(state, frame({
      capturedAtMs: index * 100,
      predictions: [{ model: 'knife', label: 'knife', confidence: 0.47, threshold: 0.45, trackId: 1 }],
    }));
    state = result.state;
    requests += result.requests.length;
  }
  assert.ok(requests > 0 && requests <= 4, `thirty seconds of one incident produced ${requests} requests`);
});

test('nothing is encoded when nothing is selected', async () => {
  let encodes = 0;
  const report = await submitCandidates([], {
    captureThumbnail: () => { encodes += 1; return 'data:image/jpeg;base64,abc'; },
  });
  assert.equal(encodes, 0, 'an empty batch must not touch the canvas');
  assert.deepEqual(report, { stored: 0, failed: 0 });
});

test('the thumbnail is captured once per batch, not once per request', async () => {
  let encodes = 0;
  const requests = [1, 2, 3].map((index) => ({
    dedupKey: `key-${index}`,
    source: { cameraId: 'camera-1', sourceType: 'rtsp' as const, capturedAt: '2026-09-18T08:00:00.000Z' },
    prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: 0.47, threshold: 0.45 },
    hardExampleReasons: ['near_threshold' as const],
    priority: 3,
    environment: { frameWidth: 1280, frameHeight: 720, trackId: index },
  }));
  const report = await submitCandidates(requests, {
    captureThumbnail: () => { encodes += 1; return 'data:image/jpeg;base64,abc'; },
    fetchImpl: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
    newId: () => 'fixed-id',
  });
  assert.equal(encodes, 1);
  assert.equal(report.stored, 3);
});

test('a failing network is counted, never thrown', async () => {
  const report = await submitCandidates([{
    dedupKey: 'key',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T08:00:00.000Z' },
    prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: 0.47, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 1 },
  }], {
    fetchImpl: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch,
  });
  assert.deepEqual(report, { stored: 0, failed: 1 });
});

test('a store that refuses the write is counted, never thrown', async () => {
  const report = await submitCandidates([{
    dedupKey: 'key',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T08:00:00.000Z' },
    prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: 0.47, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 1 },
  }], {
    fetchImpl: (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch,
  });
  assert.deepEqual(report, { stored: 0, failed: 1 });
});

test('a tainted canvas loses the image, not the sample', async () => {
  let body: Record<string, unknown> = {};
  const report = await submitCandidates([{
    dedupKey: 'key',
    source: { cameraId: 'camera-1', sourceType: 'rtsp', capturedAt: '2026-09-18T08:00:00.000Z' },
    prediction: { model: 'knife', modelVersion: 'v', label: 'knife', confidence: 0.47, threshold: 0.45 },
    hardExampleReasons: ['near_threshold'],
    priority: 3,
    environment: { frameWidth: 1280, frameHeight: 720, trackId: 1 },
  }], {
    // toDataURL throws on a cross-origin video frame.
    captureThumbnail: () => { throw new Error('tainted canvas'); },
    fetchImpl: (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch,
  });
  assert.equal(report.stored, 1);
  assert.deepEqual(body.evidence, {}, 'the reasons and provenance are still worth having');
});

test('two tabs derive the same dedup key for the same moment', () => {
  const input = frame({
    capturedAtMs: 1_000_000,
    predictions: [{ model: 'knife', label: 'knife', confidence: 0.47, threshold: 0.45, trackId: 1 }],
  });
  const first = collectFromFrame(createActiveLearningState(), input);
  const second = collectFromFrame(createActiveLearningState(), { ...input, capturedAtMs: 1_000_400 });
  assert.equal(first.requests[0].dedupKey, second.requests[0].dedupKey);
});
