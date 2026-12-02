import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  evaluateFrame,
  type BehaviorEvent,
  type DecisionState,
  type FrameObservation,
  type PersonObservation,
} from './decision-engine.ts';

const sitting = (trackId: number, detectionScore = 0.8): PersonObservation =>
  ({ trackId, detectionScore, posture: 'sitting', postureAgreement: 1 });
const standing = (trackId: number, detectionScore = 0.8): PersonObservation =>
  ({ trackId, detectionScore, posture: 'standing', postureAgreement: 1 });

function frame(
  captureTime: number,
  frameId: number,
  overrides: Partial<FrameObservation> = {},
): FrameObservation {
  return {
    cameraId: 'cam-1',
    frame: {
      status: 'fresh',
      frameId,
      mediaTime: frameId * 0.1,
      captureTime,
      frozenForMs: 0,
      discontinuity: false,
    },
    quality: { compromised: false, reason: 'ok' },
    people: [],
    phones: [],
    knives: [],
    intrusionTrackIds: [],
    intrusionEntries: [],
    zoneEnabled: false,
    modelVersion: 'coco@sha256:abc',
    configVersion: 'cfg-1',
    ...overrides,
  };
}

function drive(observations: readonly FrameObservation[], options = DEFAULT_DECISION_OPTIONS) {
  let state: DecisionState = createDecisionState();
  const events: BehaviorEvent[] = [];
  const decisions = observations.map((observation) => {
    const result = evaluateFrame(state, observation, options);
    state = result.state;
    events.push(...result.decision.events);
    return result.decision;
  });
  return { state, events, decisions };
}

const heldPhone = (ownerTrackId: number, score = 0.6) =>
  ({ score, association: 'held_candidate' as const, ownerTrackId });
const heldKnife = (ownerTrackId: number, evidenceKey = 'knife-a', score = 0.7) =>
  ({ score, association: 'held_candidate' as const, ownerTrackId, evidenceKey });

// --- Regression: two qualifying people must produce two events ---------------
// Alert de-duplication keyed on one scene-wide `activeIncident` string meant the
// first person's event blocked the second's, and whichever behaviour wrote the
// string last cleared the other's cooldown.

test('hai người ngồi cầm điện thoại tạo hai sự kiện riêng với đúng trackId', () => {
  const people = [sitting(1), sitting(2)];
  const phones = [heldPhone(1), heldPhone(2)];
  const { events } = drive([
    frame(0, 1, { people, phones }),
    frame(1_600, 2, { people, phones }),
  ]);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 2);
  assert.deepEqual(phoneEvents.map((event) => event.trackId).sort(), [1, 2]);
  assert.notEqual(phoneEvents[0].incidentKey, phoneEvents[1].incidentKey);
});

test('timer của hai người chạy độc lập theo thời điểm riêng', () => {
  const { events } = drive([
    frame(0, 1, { people: [sitting(1), sitting(2)], phones: [heldPhone(1)] }),
    frame(1_000, 2, { people: [sitting(1), sitting(2)], phones: [heldPhone(1), heldPhone(2)] }),
    frame(1_600, 3, { people: [sitting(1), sitting(2)], phones: [heldPhone(1), heldPhone(2)] }),
  ]);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone');
  assert.deepEqual(phoneEvents.map((event) => event.trackId), [1], 'người 2 mới giữ 600ms, chưa đủ ngưỡng');
});

// --- Regression: priority must not gate evaluation --------------------------
// The phone timer was updated only inside the `phoneUse.sitting` branch of an
// else-if chain below the knife and intrusion branches, so an active knife or
// intrusion froze it instead of advancing or resetting it.

test('người cầm dao ở cùng khung hình không làm đóng băng timer điện thoại', () => {
  const people = [sitting(1), standing(2)];
  const phones = [heldPhone(1)];
  const knives = [heldKnife(2)];
  const { events, decisions } = drive([
    frame(0, 1, { people, phones, knives }),
    frame(1_600, 2, { people, phones, knives }),
  ]);
  assert.equal(decisions[1].headline, 'knife_holder', 'dao vẫn là tiêu đề ưu tiên');
  const behaviors = events.map((event) => event.behavior).sort();
  assert.deepEqual(behaviors, ['knife_holder', 'sitting_phone'], 'cả hai hành vi đều phải tạo sự kiện');
});

test('xâm nhập vùng cấm không chặn xử lý điện thoại và đông người', () => {
  const people = [sitting(1), sitting(2), sitting(3), sitting(4)];
  const phones = [heldPhone(1)];
  const observations = [];
  for (let tick = 0; tick <= 4_500; tick += 500) {
    observations.push(frame(tick, tick / 500 + 1, { people, phones, intrusionTrackIds: [3], zoneEnabled: true }));
  }
  const { events, decisions } = drive(observations);
  const last = decisions[decisions.length - 1];
  assert.equal(last.headline, 'intrusion');
  const kinds = new Set(events.map((event) => event.behavior));
  assert.ok(kinds.has('intrusion'), 'xâm nhập phải tạo sự kiện');
  assert.ok(kinds.has('sitting_phone'), 'điện thoại vẫn phải được xử lý');
  assert.ok(kinds.has('crowd'), 'đông người vẫn phải được xử lý');
  assert.equal(last.behaviors.crowd.confirmed, true);
  assert.equal(last.behaviors.sitting_phone.confirmed, true);
});

// --- Regression: frozen frames must not accumulate evidence -----------------

test('khung hình đứng hình không cộng thời gian cho bất kỳ hành vi nào', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const fresh = frame(0, 1, { people, phones });
  const frozen: FrameObservation = {
    ...frame(2_000, 1, { people, phones }),
    frame: { status: 'stale', frameId: 1, mediaTime: 0.1, captureTime: 2_000, frozenForMs: 2_000, discontinuity: false },
  };
  const { events, decisions } = drive([fresh, frozen, frame(2_100, 2, { people, phones })]);
  assert.equal(decisions[1].skipped, 'stale');
  assert.deepEqual(events.filter((event) => event.behavior === 'sitting_phone'), []);
  assert.equal(decisions[2].behaviors.sitting_phone.confirmed, false, 'sau khi đứng hình phải tích lại từ đầu');
});

test('khung hình lặp lại giữ nguyên tiến độ nhưng không cộng thêm', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const repeat: FrameObservation = {
    ...frame(800, 1, { people, phones }),
    frame: { status: 'repeat', frameId: 1, mediaTime: 0.1, captureTime: 800, frozenForMs: 800, discontinuity: false },
  };
  const { events } = drive([
    frame(0, 1, { people, phones }),
    repeat,
    frame(1_600, 2, { people, phones }),
  ]);
  assert.equal(events.filter((event) => event.behavior === 'sitting_phone').length, 1);
});

test('gián đoạn (seek/kết nối lại) xóa bằng chứng đã tích', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const resumed: FrameObservation = {
    ...frame(1_600, 2, { people, phones }),
    frame: { status: 'fresh', frameId: 2, mediaTime: 0.2, captureTime: 1_600, frozenForMs: 0, discontinuity: true },
  };
  const { events } = drive([frame(0, 1, { people, phones }), resumed]);
  assert.deepEqual(events, [], 'không được tính thời gian trước gián đoạn');
});

// --- Evidence quality -------------------------------------------------------

test('sự kiện mang frameId, mediaTime, model/config version và lý do', () => {
  const { events } = drive([
    frame(0, 7, { people: [sitting(1)], phones: [heldPhone(1, 0.55)] }),
    frame(1_600, 8, { people: [sitting(1)], phones: [heldPhone(1, 0.55)] }),
  ]);
  const [event] = events.filter((item) => item.behavior === 'sitting_phone');
  assert.equal(event.frameId, 8);
  assert.equal(event.mediaTime, 0.8);
  assert.equal(event.captureTime, 1_600);
  assert.equal(event.modelVersion, 'coco@sha256:abc');
  assert.equal(event.configVersion, 'cfg-1');
  assert.equal(event.confidence, 0.55);
  assert.equal(event.confidenceBasis, 'phone_detection_score');
  assert.match(event.reason, /ngưỡng 1500ms/);
});

test('hành vi không có điểm model thì confidence là null, không phải 0', () => {
  const { events } = drive([
    frame(0, 1, { quality: { compromised: true, reason: 'too-dark' } }),
    frame(2_600, 2, { quality: { compromised: true, reason: 'too-dark' } }),
  ]);
  const [event] = events;
  assert.equal(event.behavior, 'camera_quality');
  assert.equal(event.confidence, null);
  assert.equal(event.confidenceBasis, 'not_a_model_score');
});

test('điểm phát hiện người không bị gọi là độ tin cậy tư thế', () => {
  const { events } = drive([
    frame(0, 1, { people: [sitting(1, 0.91)], phones: [heldPhone(1, 0.42)] }),
    frame(1_600, 2, { people: [sitting(1, 0.91)], phones: [heldPhone(1, 0.42)] }),
  ]);
  const [event] = events.filter((item) => item.behavior === 'sitting_phone');
  assert.equal(event.confidence, 0.42, 'confidence của sự kiện là điểm của điện thoại được ghép');
  assert.notEqual(event.confidence, 0.91);
});

// --- Association strength ---------------------------------------------------

test('điện thoại chỉ nhìn thấy hoặc cạnh người không tạo cảnh báo cầm', () => {
  const people = [sitting(1)];
  const { events, decisions } = drive([
    frame(0, 1, { people, phones: [{ score: 0.8, association: 'visible_only', ownerTrackId: null }] }),
    frame(1_600, 2, { people, phones: [{ score: 0.8, association: 'near_person', ownerTrackId: 1 }] }),
    frame(3_200, 3, { people, phones: [{ score: 0.8, association: 'near_person', ownerTrackId: 1 }] }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'sitting_phone'), []);
  assert.equal(decisions[2].behaviors.sitting_phone.confirmed, false);
});

test('dao trên bàn không gắn với người thì không báo người cầm dao', () => {
  const people = [standing(1)];
  const knives = [{ score: 0.9, association: 'visible_only' as const, ownerTrackId: null, evidenceKey: 'k1' }];
  const { events, decisions } = drive([
    frame(0, 1, { people, knives }),
    frame(1_400, 2, { people, knives }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'knife_holder'), []);
  assert.match(decisions[1].behaviors.knife_holder.detail, /chưa gắn với người/);
});

test('người đứng cầm điện thoại không phải hành vi cảnh báo', () => {
  const people = [standing(1)];
  const phones = [heldPhone(1)];
  const { events } = drive([frame(0, 1, { people, phones }), frame(1_600, 2, { people, phones })]);
  assert.deepEqual(events.filter((event) => event.behavior === 'sitting_phone'), []);
});

test('dao khác trên cùng một người không kế thừa timer của dao cũ', () => {
  const people = [standing(1)];
  const { events } = drive([
    frame(0, 1, { people, knives: [heldKnife(1, 'knife-a')] }),
    frame(600, 2, { people, knives: [heldKnife(1, 'knife-a')] }),
    frame(1_000, 3, { people, knives: [heldKnife(1, 'knife-b')] }),
    frame(1_400, 4, { people, knives: [heldKnife(1, 'knife-b')] }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'knife_holder'), []);
});

// --- A missed phone frame is not a put-down phone ---------------------------
// The phone class misses roughly one held phone in four per frame. Treating each
// miss as "no phone" restarted the 1.5s run, so a phone held for several seconds
// could fail to confirm on a detector that saw it most of the time.

test('một khung bỏ sót điện thoại không xóa tiến độ người đang ngồi', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const { events } = drive([
    frame(0, 1, { people, phones }),
    frame(500, 2, { people, phones }),
    frame(800, 3, { people }),
    frame(1_000, 4, { people, phones }),
    frame(1_500, 5, { people, phones }),
    frame(2_100, 6, { people, phones }),
  ]);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 1);
  // 500ms credited, 500ms bridged and not credited, then 1,100ms more.
  assert.equal(phoneEvents[0].frameId, 6);
});

test('đứng dậy vẫn kết thúc chuỗi điện thoại ngay', () => {
  const phones = [heldPhone(1)];
  const { events } = drive([
    frame(0, 1, { people: [sitting(1)], phones }),
    frame(700, 2, { people: [sitting(1)], phones }),
    frame(900, 3, { people: [standing(1)], phones }),
    frame(1_000, 4, { people: [sitting(1)], phones }),
    frame(1_600, 5, { people: [sitting(1)], phones }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'sitting_phone'), []);
});

test('bỏ sót điện thoại lâu hơn thời gian ân hạn thì chuỗi kết thúc', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const { events } = drive([
    frame(0, 1, { people, phones }),
    frame(1_000, 2, { people, phones }),
    frame(1_100, 3, { people }),
    frame(1_600, 4, { people }),
    frame(1_700, 5, { people, phones }),
    frame(2_000, 6, { people, phones }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'sitting_phone'), []);
});

// --- Knife identity follows the knife, not a pixel grid ---------------------
// The evidence key is a box quantised to 24px cells. A held knife moves with the
// hand, so its key changed between scans and every change restarted the run:
// a knife held for seconds could never reach knifeConfirmMs, and each change
// that did confirm opened a new incident.

const knifeAt = (ownerTrackId: number, x: number, y: number, score = 0.7) => ({
  score,
  association: 'held_candidate' as const,
  ownerTrackId,
  evidenceKey: `knife:${Math.round(x / 24)},${Math.round(y / 24)}`,
  box: { x1: x, y1: y, x2: x + 30, y2: y + 60 },
});

test('dao di chuyển theo tay vẫn là cùng một dao và được xác nhận', () => {
  const people = [standing(1)];
  const { events } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(400, 2, { people, knives: [knifeAt(1, 113, 211)] }),
    frame(800, 3, { people, knives: [knifeAt(1, 127, 226)] }),
    frame(1_300, 4, { people, knives: [knifeAt(1, 140, 239)] }),
  ]);
  const knifeEvents = events.filter((event) => event.behavior === 'knife_holder');
  assert.equal(knifeEvents.length, 1, 'khóa lưới đổi nhưng vẫn là một dao, đủ 1200ms thì phải báo');
  assert.match(knifeEvents[0].incidentKey, /knife:4,8$/, 'incident giữ định danh lần đầu thấy dao');
});

test('dao ở vị trí khác hẳn trên cùng người không kế thừa timer', () => {
  const people = [standing(1)];
  const { events } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 100)] }),
    frame(600, 2, { people, knives: [knifeAt(1, 100, 100)] }),
    frame(1_000, 3, { people, knives: [knifeAt(1, 700, 400)] }),
    frame(1_400, 4, { people, knives: [knifeAt(1, 700, 400)] }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'knife_holder'), []);
});

test('một lần quét bỏ sót dao không xóa tiến độ, nhưng thời gian bỏ sót không được cộng', () => {
  const people = [standing(1)];
  const { events, decisions } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(700, 2, { people, knives: [knifeAt(1, 102, 202)] }),
    frame(1_000, 3, { people, knives: [] }),
    frame(1_600, 4, { people, knives: [knifeAt(1, 104, 204)] }),
    frame(2_100, 5, { people, knives: [knifeAt(1, 106, 206)] }),
  ]);
  assert.equal(decisions[3].behaviors.knife_holder.confirmed, false, '700ms + 0ms bắc cầu chưa đủ 1200ms');
  const knifeEvents = events.filter((event) => event.behavior === 'knife_holder');
  assert.equal(knifeEvents.length, 1);
  assert.equal(knifeEvents[0].frameId, 5);
});

test('bỏ sót dao lâu hơn thời gian ân hạn thì chuỗi kết thúc', () => {
  const people = [standing(1)];
  const { events } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(700, 2, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(1_500, 3, { people, knives: [] }),
    frame(2_300, 4, { people, knives: [] }),
    frame(3_300, 5, { people, knives: [] }),
    frame(3_400, 6, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(4_100, 7, { people, knives: [knifeAt(1, 100, 200)] }),
  ]);
  assert.deepEqual(events.filter((event) => event.behavior === 'knife_holder'), [],
    'bỏ sót 2600ms > 2500ms: chuỗi đứt, phải tích lại từ đầu: 700ms mới, chưa đủ ngưỡng');
});

test('hai lần quét liên tiếp bỏ sót dao (camera UGREEN) vẫn được bắc cầu, không cộng thời gian', () => {
  const people = [standing(1)];
  const { events, decisions } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(700, 2, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(1_500, 3, { people, knives: [] }),
    frame(2_300, 4, { people, knives: [] }),
    frame(3_000, 5, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(3_400, 6, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(3_500, 7, { people, knives: [knifeAt(1, 100, 200)] }),
  ]);
  assert.equal(decisions[5].behaviors.knife_holder.confirmed, false, '700 + 400ms, 2300ms bắc cầu không được cộng');
  const knifeEvents = events.filter((event) => event.behavior === 'knife_holder');
  assert.equal(knifeEvents.length, 1);
  assert.equal(knifeEvents[0].frameId, 7, '700 + 500 = 1200ms mới đủ ngưỡng');
});

test('dao đã xác nhận vẫn giữ cảnh báo qua 2 lần quét bỏ sót, rồi tắt sau 2500ms', () => {
  const people = [standing(1)];
  const { decisions } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(1_300, 2, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(2_100, 3, { people, knives: [] }),
    frame(2_900, 4, { people, knives: [] }),
    frame(3_900, 5, { people, knives: [] }),
  ]);
  assert.equal(decisions[1].behaviors.knife_holder.confirmed, true);
  assert.equal(decisions[3].headline, 'knife_holder', 'bỏ sót 1600ms vẫn trong ân hạn');
  assert.notEqual(decisions[4].headline, 'knife_holder', 'bỏ sót 2600ms: hết ân hạn, cảnh báo tắt');
});

test('ân hạn dao giữ cùng incident qua bỏ sót, không báo trùng, hết run mới mở lại', () => {
  const people = [standing(1)];
  let state = createDecisionState();
  const step = (time: number, id: number, present: boolean) => {
    const result = evaluateFrame(state, frame(time, id, {
      people, knives: present ? [knifeAt(1, 100, 200)] : [],
    }));
    state = result.state;
    return result.decision;
  };
  step(0, 1, true);
  const first = step(1_300, 2, true).events.find((event) => event.behavior === 'knife_holder');
  assert.ok(first);
  assert.equal(state.incidents.get(first.incidentKey)?.openedAt, 1_300);
  step(2_100, 3, false);
  assert.equal(step(3_300, 4, false).behaviors.knife_holder.confirmed, true);
  assert.equal(state.incidents.get(first.incidentKey)?.openedAt, 1_300,
    'incident phải còn sống cùng run, dù đã quá incidentClearMs');
  assert.equal(step(3_700, 5, true).events.filter((event) => event.behavior === 'knife_holder').length, 0,
    'cùng dao trở lại trong ân hạn không được mở sự kiện trùng');
  assert.equal(state.incidents.get(first.incidentKey)?.openedAt, 1_300);
  step(4_500, 6, false);
  assert.equal(step(6_201, 7, false).behaviors.knife_holder.confirmed, false);
  assert.equal(state.knifeHold.tracks.size, 0);
  assert.equal(state.incidents.has(first.incidentKey), false);
  step(6_300, 8, true);
  const next = step(7_600, 9, true).events.find((event) => event.behavior === 'knife_holder');
  assert.ok(next, 'run mới đủ thời gian phải báo trở lại');
  assert.equal(next.incidentKey, first.incidentKey);
  assert.equal(next.reminder, false);
  assert.equal(state.incidents.get(next.incidentKey)?.openedAt, 7_600);
});

test('dao đã xác nhận vẫn là tiêu đề khi một lần quét bỏ sót', () => {
  const people = [standing(1)];
  const { decisions } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(1_300, 2, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(1_700, 3, { people, knives: [] }),
  ]);
  assert.equal(decisions[1].behaviors.knife_holder.confirmed, true);
  assert.equal(decisions[2].headline, 'knife_holder');
  assert.equal(decisions[2].level, 'danger');
  assert.match(decisions[2].behaviors.knife_holder.detail, /chưa thấy lại dao/);
});

test('hai dao trên cùng người: dao tiếp nối chuỗi được ưu tiên', () => {
  const people = [standing(1)];
  const { events } = drive([
    frame(0, 1, { people, knives: [knifeAt(1, 100, 200)] }),
    frame(700, 2, { people, knives: [knifeAt(1, 100, 200, 0.6), knifeAt(1, 800, 500, 0.9)] }),
    frame(1_300, 3, { people, knives: [knifeAt(1, 100, 200, 0.6), knifeAt(1, 800, 500, 0.9)] }),
  ]);
  assert.equal(events.filter((event) => event.behavior === 'knife_holder').length, 1,
    'dao thứ hai tự tin hơn không được xóa tiến độ của dao đang theo dõi');
});

// --- Cooldown / reminder ----------------------------------------------------

test('điều kiện vẫn đúng thì chỉ nhắc lại sau incidentReminderMs', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  // A real loop runs every few hundred ms; a continuous hold therefore produces
  // one alert and then one reminder, not one per frame.
  const observations = [];
  for (let tick = 0; tick <= 63_000; tick += 500) {
    observations.push(frame(tick, tick / 500 + 1, { people, phones }));
  }
  const { events } = drive(observations);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 2);
  assert.equal(phoneEvents[0].reminder, false);
  assert.equal(phoneEvents[1].reminder, true);
});

test('ảnh không đủ chất lượng thì mọi hành vi khác không được đánh giá', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const { decisions } = drive([
    frame(0, 1, { people, phones }),
    frame(1_000, 2, { people, phones, quality: { compromised: true, reason: 'obstructed' } }),
  ]);
  assert.equal(decisions[1].headline, 'camera_quality');
  assert.equal(decisions[1].behaviors.sitting_phone.confirmed, false);
  assert.match(decisions[1].behaviors.sitting_phone.detail, /không đủ chất lượng/);
});

test('người rời khung hình lâu thì lần tái phạm sau là sự kiện mới', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const { events } = drive([
    frame(0, 1, { people, phones }),
    frame(1_600, 2, { people, phones }),
    frame(4_000, 3, {}),
    frame(8_000, 4, {}),
    frame(10_000, 5, { people, phones }),
    frame(11_600, 6, { people, phones }),
  ]);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone');
  assert.equal(phoneEvents.length, 2);
  assert.deepEqual(phoneEvents.map((event) => event.reminder), [false, false]);
});

// --- Regression: track ids are reissued after a discontinuity ------------------
// The dashboard restarts its person tracker on a stall or reconnect, so the next
// person is #1 again. The old #1's incident kept its reminder cooldown and
// swallowed the new person's alert.

test('sau gián đoạn, người mới mang lại trackId cũ vẫn được cảnh báo', () => {
  const people = [sitting(1)];
  const phones = [heldPhone(1)];
  const { events } = drive([
    frame(0, 1, { people, phones }),
    frame(1_600, 2, { people, phones }),
    frame(2_000, 3, { people, phones, frame: { status: 'fresh', frameId: 3, mediaTime: 0.3, captureTime: 2_000, frozenForMs: 0, discontinuity: true } }),
    frame(3_700, 4, { people, phones }),
  ]);
  const phoneEvents = events.filter((event) => event.behavior === 'sitting_phone' && !event.reminder);
  assert.equal(phoneEvents.length, 2, 'the person after the reset is a new incident');
});

// --- Known people are not a crowd -------------------------------------------

test('người quen đã nhận ra không bị tính vào cảnh báo đông người', () => {
  const named = (trackId: number, knownName: string) => ({ ...sitting(trackId), knownName });
  const people = [named(1, 'An'), named(2, 'Bình'), sitting(3), sitting(4), sitting(5)];
  const quiet = [];
  for (let tick = 0; tick <= 6_000; tick += 500) quiet.push(frame(tick, tick / 500 + 1, { people }));
  const first = drive(quiet);
  assert.equal(first.decisions.at(-1)!.behaviors.crowd.confirmed, false, '3 người lạ < ngưỡng 4');
  assert.ok(!first.events.some((event) => event.behavior === 'crowd'));

  const busy = [];
  const more = [...people, sitting(6)];
  for (let tick = 0; tick <= 6_000; tick += 500) busy.push(frame(tick, tick / 500 + 1, { people: more }));
  const second = drive(busy);
  assert.equal(second.decisions.at(-1)!.behaviors.crowd.confirmed, true, '4 người lạ = ngưỡng');
  const event = second.events.find((item) => item.behavior === 'crowd');
  assert.ok(event);
  assert.match(event.label, /4 người chưa nhận ra, ngoài ra 2 người quen: An, Bình/);
});
