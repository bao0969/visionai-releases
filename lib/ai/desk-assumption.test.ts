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
