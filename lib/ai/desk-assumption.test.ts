import assert from 'node:assert/strict';
import test from 'node:test';
import { inferCoarsePosture, type Detection } from '../../app/vision-base.ts';
import { createPostureStabilizerState, stabilizePostureDetections } from './posture-stabilizer.ts';
import { describePeople, describePhones } from './observation.ts';
import { createDecisionState, evaluateFrame, sittingPhoneBanner, type BehaviorStatus } from './decision-engine.ts';

// Full pipeline, real functions (Codex 14:53): box -> stabilizer -> observation -> decision engine.
const frame = { width: 960, height: 540 };
const seatedLookingBox = [308, 120, 642, 540] as const;   // close-up, cut at the bottom (measured UGREEN layout)
const person = (box: readonly number[], score = 0.9): Detection => ({
  x1: box[0], y1: box[1], x2: box[2], y2: box[3], score, group: 'posture', classId: 0, label: 'person',
});
const phone: Detection = { x1: 430, y1: 200, x2: 470, y2: 270, score: 0.9, group: 'phone', classId: 67, label: 'phone' };

type PoseFor = Parameters<typeof stabilizePostureDetections>[3];

function drive(deskCamera: boolean, poseFor: PoseFor = () => null) {
  let stabilizer = createPostureStabilizerState();
  let state = createDecisionState();
  const events: Array<{ behavior: string; label: string; reason: string }> = [];
  const banners: Array<{ status: BehaviorStatus; banner: readonly [string, string]; eventThisFrame: boolean }> = [];
  let people: Detection[] = [];
  for (let captureTime = 0; captureTime <= 2500; captureTime += 100) {
    const raw = inferCoarsePosture([person(seatedLookingBox)], 2.3, frame, { deskCamera });
    const stabilized = stabilizePostureDetections(stabilizer, raw, captureTime, poseFor);
    stabilizer = stabilized.state;
    people = stabilized.people;
    const result = evaluateFrame(state, {
      cameraId: 'desk-assumption-test',
      frame: { status: 'fresh', frameId: captureTime / 100 + 1, mediaTime: captureTime / 1000, captureTime, frozenForMs: 0, discontinuity: false },
      quality: { compromised: false, reason: 'ok' },
      people: describePeople(people, stabilizer), phones: describePhones([phone], people),
      knives: [], intrusionTrackIds: [], intrusionEntries: [], zoneEnabled: false,
      modelVersion: 'test', configVersion: 'test',
    } as Parameters<typeof evaluateFrame>[1]);
    state = result.state;
    events.push(...result.decision.events.map((event) => ({ behavior: event.behavior, label: event.label, reason: event.reason })));
    const status = result.decision.behaviors.sitting_phone;
    if (status.pending || status.confirmed) {
      banners.push({ status, banner: sittingPhoneBanner(status),
        eventThisFrame: result.decision.events.some((event) => event.behavior === 'sitting_phone') });
    }
  }
  return { person: people[0], events, banners };
}

test('chế độ webcam bàn: tư thế nhận dạng vẫn là unknown, ngồi chỉ là giả định có ghi rõ', () => {
  const { person: seen, events } = drive(true);
  assert.equal(seen.posture, 'unknown', 'no body evidence: recognition must not claim sitting');
  assert.equal(seen.deskAssumedSitting, true);
  const alerts = events.filter((event) => event.behavior === 'sitting_phone');
  assert.ok(alerts.length > 0, 'the owner-configured desk assumption may still raise the phone alert');
  for (const alert of alerts) {
    assert.match(alert.label, /giả định/);
    assert.match(alert.reason, /CHƯA nhận dạng được/);
  }
});

test('tắt chế độ webcam bàn: hộp bị cắt không suy ra gì và không có cảnh báo', () => {
  const { person: seen, events } = drive(false);
  assert.equal(seen.posture, 'unknown');
  assert.equal(seen.deskAssumedSitting, undefined);
  assert.equal(events.filter((event) => event.behavior === 'sitting_phone').length, 0);
});

test('khớp xương nói đứng thì giả định webcam bàn bị bỏ, không cảnh báo ngồi cầm điện thoại', () => {
  const standing: PoseFor = () => ({
    verdict: { posture: 'standing', reason: 'knee-straight' as never, kneeDrop: 1 },
    observedAt: 0,
    box: { x1: seatedLookingBox[0], y1: seatedLookingBox[1], x2: seatedLookingBox[2], y2: seatedLookingBox[3] },
  });
  // A verdict observed "now" each frame.
  let now = 0;
  const poseNow: PoseFor = (trackId, index) => ({ ...standing(trackId, index)!, observedAt: now });
  let stabilizer = createPostureStabilizerState();
  let state = createDecisionState();
  let alerts = 0;
  let last: Detection | undefined;
  for (let captureTime = 0; captureTime <= 2500; captureTime += 100) {
    now = captureTime;
    const raw = inferCoarsePosture([person(seatedLookingBox)], 2.3, frame, { deskCamera: true });
    const stabilized = stabilizePostureDetections(stabilizer, raw, captureTime, poseNow);
    stabilizer = stabilized.state;
    last = stabilized.people[0];
    const result = evaluateFrame(state, {
      cameraId: 'desk-assumption-test',
      frame: { status: 'fresh', frameId: captureTime / 100 + 1, mediaTime: captureTime / 1000, captureTime, frozenForMs: 0, discontinuity: false },
      quality: { compromised: false, reason: 'ok' },
      people: describePeople(stabilized.people, stabilizer), phones: describePhones([phone], stabilized.people),
      knives: [], intrusionTrackIds: [], intrusionEntries: [], zoneEnabled: false,
      modelVersion: 'test', configVersion: 'test',
    } as Parameters<typeof evaluateFrame>[1]);
    state = result.state;
    alerts += result.decision.events.filter((event) => event.behavior === 'sitting_phone').length;
  }
  assert.equal(last?.posture, 'standing');
  assert.equal(last?.postureSource, 'pose');
  assert.equal(alerts, 0);
});

test('banner chính ghi rõ giả định ở mọi khung: chờ xác minh, đã xác nhận, và khung không phát event (cooldown)', () => {
  const { banners } = drive(true);
  assert.ok(banners.some((b) => b.status.pending && !b.status.confirmed), 'a pending phase exists');
  assert.ok(banners.some((b) => b.status.confirmed && !b.eventThisFrame), 'a confirmed frame without a new event exists');
  for (const { status, banner: [title, body] } of banners) {
    assert.equal(status.assumedSitting, true);
    assert.match(title, /giả định webcam bàn/);
    assert.match(body, /chưa nhận dạng được/);
    assert.doesNotMatch(body, /đúng người đang ngồi/);
  }
});

test('ngồi nhận dạng thật (khớp xương) giữ lời nhận dạng thông thường, không ghi giả định', () => {
  let now = 0;
  const poseSitting: PoseFor = () => ({
    verdict: { posture: 'sitting', reason: 'knee-bent' as never, kneeDrop: 0.1 }, observedAt: now,
    box: { x1: seatedLookingBox[0], y1: seatedLookingBox[1], x2: seatedLookingBox[2], y2: seatedLookingBox[3] },
  });
  let stabilizer = createPostureStabilizerState();
  let state = createDecisionState();
  let confirmedBanner: readonly [string, string] | null = null;
  for (let captureTime = 0; captureTime <= 2500; captureTime += 100) {
    now = captureTime;
    const raw = inferCoarsePosture([person(seatedLookingBox)], 2.3, frame, { deskCamera: true });
    const stabilized = stabilizePostureDetections(stabilizer, raw, captureTime, poseSitting);
    stabilizer = stabilized.state;
    const result = evaluateFrame(state, {
      cameraId: 'desk-assumption-test',
      frame: { status: 'fresh', frameId: captureTime / 100 + 1, mediaTime: captureTime / 1000, captureTime, frozenForMs: 0, discontinuity: false },
      quality: { compromised: false, reason: 'ok' },
      people: describePeople(stabilized.people, stabilizer), phones: describePhones([phone], stabilized.people),
      knives: [], intrusionTrackIds: [], intrusionEntries: [], zoneEnabled: false,
      modelVersion: 'test', configVersion: 'test',
    } as Parameters<typeof evaluateFrame>[1]);
    state = result.state;
    const status = result.decision.behaviors.sitting_phone;
    if (status.confirmed) confirmedBanner = sittingPhoneBanner(status);
    assert.notEqual(status.assumedSitting, true);
  }
  assert.deepEqual(confirmedBanner?.[0], 'Cảnh báo: ngồi cầm điện thoại');
});

// --- Basis per phone run through grace frames (Codex 15:21) ---------------------------------------------
type Step = { boxes: Array<readonly number[]>; phones: Detection[]; pose?: Array<'sitting' | 'torso-not-upright' | null> };

function script(steps: Array<[number, Step]>) {
  let stabilizer = createPostureStabilizerState();
  let state = createDecisionState();
  const frames: Array<{ t: number; status: BehaviorStatus; banner: readonly [string, string] }> = [];
  for (const [t, step] of steps) {
    const raw = inferCoarsePosture(step.boxes.map((b) => person(b)), 2.3, frame, { deskCamera: true });
    const poseFor: PoseFor = (_trackId, index) => {
      const kind = step.pose?.[index];
      if (!kind) return null;
      const b = step.boxes[index];
      return {
        verdict: kind === 'sitting'
          ? { posture: 'sitting', reason: 'knee-bent' as never, kneeDrop: 0.1 }
          : { posture: 'unknown', reason: 'torso-not-upright' as never, kneeDrop: null },
        observedAt: t, box: { x1: b[0], y1: b[1], x2: b[2], y2: b[3] },
      };
    };
    const stabilized = stabilizePostureDetections(stabilizer, raw, t, poseFor);
    stabilizer = stabilized.state;
    const result = evaluateFrame(state, {
      cameraId: 'desk-basis-test',
      frame: { status: 'fresh', frameId: t / 100 + 1, mediaTime: t / 1000, captureTime: t, frozenForMs: 0, discontinuity: false },
      quality: { compromised: false, reason: 'ok' },
      people: describePeople(stabilized.people, stabilizer), phones: describePhones(step.phones, stabilized.people),
      knives: [], intrusionTrackIds: [], intrusionEntries: [], zoneEnabled: false,
      modelVersion: 'test', configVersion: 'test',
    } as Parameters<typeof evaluateFrame>[1]);
    state = result.state;
    const status = result.decision.behaviors.sitting_phone;
    frames.push({ t, status, banner: sittingPhoneBanner(status) });
  }
  return frames;
}

const seen: Step = { boxes: [seatedLookingBox], phones: [phone] };
const gone: Step = { boxes: [], phones: [] };
const notUpright: Step = { boxes: [seatedLookingBox], phones: [phone], pose: ['torso-not-upright'] };
const until = (end: number, step: Step, from = 0): Array<[number, Step]> =>
  Array.from({ length: (end - from) / 100 + 1 }, (_, i) => [from + i * 100, step]);

function assertAssumptionBanner(f: { status: BehaviorStatus; banner: readonly [string, string] }) {
  assert.equal(f.status.assumedSitting, true, `t=${JSON.stringify(f.status)}`);
  assert.match(f.banner[0], /giả định webcam bàn/);
  assert.doesNotMatch(f.banner[1], /đúng người đang ngồi/);
}

test('run giả định đã xác nhận: mất người 1 khung vẫn ghi giả định (không thành nhận dạng ngồi)', () => {
  const frames = script([...until(2500, seen), [2600, gone]]);
  const lost = frames.at(-1)!;
  assert.equal(lost.status.confirmed, true, 'the hold bridges one missing frame');
  assertAssumptionBanner(lost);
});

test('run giả định đã xác nhận: khớp xương báo thân không thẳng 1 khung vẫn ghi giả định', () => {
  const frames = script([...until(2500, seen), [2600, notUpright]]);
  const f = frames.at(-1)!;
  if (f.status.confirmed || f.status.pending) assertAssumptionBanner(f);
});

test('run giả định đang chờ: mất người vẫn ghi giả định khi còn chờ', () => {
  const frames = script([...until(500, seen), [600, gone]]);
  const f = frames.at(-1)!;
  assert.ok(f.status.pending || f.status.confirmed);
  assertAssumptionBanner(f);
});

test('hết thời gian ân hạn thì run và cơ sở giả định cùng bị xóa', () => {
  const frames = script([...until(2500, seen), ...until(4000, gone, 2600)]);
  const end = frames.at(-1)!;
  assert.equal(end.status.confirmed, false);
  assert.equal(end.status.pending, false);
  assert.notEqual(end.status.assumedSitting, true);
});

test('ngồi nhận dạng thật bằng khớp xương rồi mất người 1 khung vẫn là nhận dạng, không thành giả định', () => {
  const sittingPose: Step = { boxes: [seatedLookingBox], phones: [phone], pose: ['sitting'] };
  const frames = script([...until(2500, sittingPose), [2600, gone]]);
  const f = frames.at(-1)!;
  assert.equal(f.status.confirmed, true);
  assert.notEqual(f.status.assumedSitting, true);
  assert.equal(f.banner[0], 'Cảnh báo: ngồi cầm điện thoại');
});

test('hai người khác cơ sở: có một run giả định thì banner phải ghi giả định', () => {
  const left = [40, 120, 420, 540] as const;
  const right = [520, 120, 900, 540] as const;
  const phoneLeft: Detection = { ...phone, x1: 200, x2: 240 };
  const phoneRight: Detection = { ...phone, x1: 680, x2: 720 };
  const two: Step = { boxes: [left, right], phones: [phoneLeft, phoneRight], pose: ['sitting', null] };
  const f = script(until(2500, two)).at(-1)!;
  assert.equal(f.status.confirmed, true);
  assertAssumptionBanner(f);
});
