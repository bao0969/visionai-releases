import assert from 'node:assert/strict';
import test from 'node:test';
import {
  associatePhonesToPeople,
  classifyPhoneUse,
  confirmSpatialDetections,
  dangerEvidenceKey,
  deduplicatePeople,
  filterDangerousDetections,
  freshSpatialDetections,
  inferCoarsePosture,
  sameDangerEvidence,
  selectClosePhoneFallback,
  type Detection,
  type ModelKey,
} from './vision.ts';

function detection(
  box: [number, number, number, number],
  classId: number,
  group: ModelKey,
  score = 0.9,
  label = 'test',
): Detection {
  const [x1, y1, x2, y2] = box;
  return { x1, y1, x2, y2, classId, group, score, label };
}

test('mỗi điện thoại chỉ được ghép với người phù hợp nhất', () => {
  const people = [
    detection([0, 0, 200, 500], 0, 'posture'),
    detection([180, 0, 380, 500], 1, 'posture'),
  ];
  const phone = detection([245, 180, 285, 270], 0, 'phone');
  const owners = associatePhonesToPeople([phone], people);
  assert.equal(owners.length, 1);
  assert.equal(owners[0].personIndex, 1);
});

test('khung người COCO được đổi sang trạng thái ngồi hoặc đứng của bản demo', () => {
  const tall = detection([10, 10, 110, 260], 0, 'posture', 0.9, 'person');
  const wide = detection([10, 10, 210, 210], 0, 'posture', 0.9, 'person');
  const [standing, sitting] = inferCoarsePosture([tall, wide]);
  assert.deepEqual([standing.classId, standing.label], [1, 'Đứng']);
  assert.deepEqual([sitting.classId, sitting.label], [0, 'Ngồi']);
});

test('người ngồi bị bàn/màn hình che khuất phần thân dưới không bị đọc nhầm thành đứng', () => {
  // Real-world box reported by a user: a person sitting at a desk far from a
  // wide-angle camera, with the desk/monitor cutting off everything below
  // the shoulders. The visible sliver is 55x145px in a ~1280px-wide frame -
  // narrow enough that its own height/width ratio (2.6) clears the standing
  // cutoff (1.55) even though the person is sitting, because occlusion
  // narrows the box far more than it shortens it.
  const occludedSitter = detection([1042, 470, 1097, 615], 0, 'posture', 0.9, 'person');
  const [result] = inferCoarsePosture([occludedSitter], 1.55, { width: 1280, height: 720 });
  assert.deepEqual([result.classId, result.label], [0, 'Ngồi']);
});

test('người đứng đầy đủ, không bị che, vẫn được nhận đúng dù có kích thước khung hình', () => {
  const fullyVisibleStander = detection([100, 40, 260, 500], 0, 'posture', 0.9, 'person');
  const [result] = inferCoarsePosture([fullyVisibleStander], 1.55, { width: 1280, height: 720 });
  assert.deepEqual([result.classId, result.label], [1, 'Đứng']);
});

test('người ngồi thẳng lưng gần camera, tay đưa lên cằm, không bị đọc nhầm thành đứng', () => {
  // Real-world box reported by a user: someone sitting upright close to the
  // camera with their elbow raised to their chin narrows the box (arm tucked
  // in, chair back cropped) enough that the old 1.55 cutoff misread it as
  // standing (ratio ~2.17) even though the person is visibly seated. Unlike
  // the earlier occlusion case this box is not a thin cropped sliver (width
  // is 11.5% of the frame, above the 6% occlusion cutoff), so this needed a
  // higher ratio threshold rather than the frame-width signal.
  const uprightCloseSitter = detection([478, 318, 617, 620], 0, 'posture', 0.9, 'person');
  const [result] = inferCoarsePosture([uprightCloseSitter], undefined, { width: 1203, height: 781 });
  assert.deepEqual([result.classId, result.label], [0, 'Ngồi']);
});

test('chỉ ngồi cầm điện thoại được phân loại là hành vi cần cảnh báo', () => {
  const phone = detection([80, 160, 125, 260], 0, 'phone');
  const sitting = classifyPhoneUse([phone], [detection([0, 0, 220, 500], 0, 'posture')]);
  const standing = classifyPhoneUse([phone], [detection([0, 0, 220, 500], 1, 'posture')]);
  assert.deepEqual({ held: sitting.held, sitting: sitting.sitting, standing: sitting.standing }, { held: true, sitting: true, standing: false });
  assert.deepEqual({ held: standing.held, sitting: standing.sitting, standing: standing.standing }, { held: true, sitting: false, standing: true });
});

test('điện thoại fallback cận cảnh cần đúng hình học và nằm trong người', () => {
  const person = detection([100, 30, 850, 700], 0, 'phoneFallback', 0.6, 'person');
  const phone = detection([350, 120, 550, 520], 67, 'phoneFallback', 0.44, 'cell phone');
  const television = detection([20, 20, 900, 650], 67, 'phoneFallback', 0.8, 'cell phone');
  assert.deepEqual(selectClosePhoneFallback([person, phone], 960, 720), [phone]);
  assert.deepEqual(selectClosePhoneFallback([person, television], 960, 720), []);
});

test('model vũ khí không được nhầm điện thoại fallback thành dao hoặc cầm vũ khí', () => {
  const phone = detection([200, 140, 360, 500], 67, 'phoneFallback', 0.5, 'cell phone');
  const knife = detection([210, 150, 350, 490], 3, 'weapon', 0.8, 'Dao');
  const weaponHolding = detection([220, 160, 340, 480], 8, 'weapon', 0.9, 'Cầm vũ khí');
  assert.deepEqual(filterDangerousDetections([knife, weaponHolding], [phone]), []);
});

test('một người không bị đếm hai lần khi sitting và standing trùng box', () => {
  const sitting = detection([10, 10, 210, 510], 0, 'posture', 0.88, 'Ngồi');
  const standingDuplicate = detection([14, 12, 208, 508], 1, 'posture', 0.71, 'Đứng');
  const anotherPerson = detection([300, 20, 470, 500], 1, 'posture', 0.82, 'Đứng');
  assert.deepEqual(deduplicatePeople([standingDuplicate, anotherPerson, sitting]), [sitting, anotherPerson]);
});

test('ứng viên nguy hiểm phải khớp cùng vật thể ở hai lần quét thật', () => {
  const first = detection([100, 100, 180, 260], 3, 'weapon', 0.82, 'Dao');
  const sameKnife = detection([105, 104, 184, 264], 3, 'weapon', 0.80, 'Dao');
  const unrelatedKnife = detection([500, 120, 580, 280], 3, 'weapon', 0.91, 'Dao');
  const wrongClass = detection([104, 103, 185, 265], 8, 'weapon', 0.91, 'Cầm vũ khí');
  assert.deepEqual(confirmSpatialDetections([first], [sameKnife, unrelatedKnife, wrongClass]), [sameKnife]);
});

test('nhãn gần nghĩa được phép dao động nhưng vẫn phải khớp đúng vị trí', () => {
  const gun = detection([100, 100, 210, 280], 1, 'weapon', 0.88, 'Súng');
  const handgunSamePlace = detection([104, 102, 214, 282], 2, 'weapon', 0.84, 'Súng ngắn');
  const slap = detection([300, 80, 520, 430], 6, 'weapon', 0.80, 'Tát');
  const violenceSamePlace = detection([305, 85, 525, 435], 7, 'weapon', 0.82, 'Bạo lực');
  assert.deepEqual(
    confirmSpatialDetections([gun, slap], [handgunSamePlace, violenceSamePlace]),
    [handgunSamePlace, violenceSamePlace],
  );
});

test('nhãn súng và hành động gần nghĩa dùng khóa thời gian ổn định', () => {
  const gun = detection([100, 100, 210, 280], 1, 'weapon', 0.88, 'Súng');
  const handgun = detection([104, 102, 214, 282], 2, 'weapon', 0.84, 'Súng ngắn');
  const punch = detection([300, 80, 520, 430], 5, 'weapon', 0.80, 'Đấm');
  const violence = detection([305, 85, 525, 435], 7, 'weapon', 0.82, 'Bạo lực');
  assert.equal(dangerEvidenceKey([gun]), dangerEvidenceKey([handgun]));
  assert.equal(dangerEvidenceKey([punch]), dangerEvidenceKey([violence]));
});

test('vật mới cùng lớp không được thừa hưởng timer nguy hiểm của vật cũ', () => {
  const firstKnife = detection([100, 100, 180, 260], 3, 'weapon', 0.82, 'Dao');
  const sameKnife = detection([105, 104, 184, 264], 3, 'weapon', 0.81, 'Dao');
  const anotherKnife = detection([500, 120, 580, 280], 3, 'weapon', 0.91, 'Dao');
  assert.equal(sameDangerEvidence([firstKnife], [sameKnife]), true);
  assert.equal(sameDangerEvidence([firstKnife], [anotherKnife]), false);

  const gun = detection([100, 100, 210, 280], 1, 'weapon', 0.88, 'Súng');
  const handgun = detection([104, 102, 214, 282], 2, 'weapon', 0.84, 'Súng ngắn');
  assert.equal(sameDangerEvidence([gun], [handgun]), true);
});

test('cache detection hết hạn hoặc có timestamp tương lai không được tái sử dụng', () => {
  const knife = detection([100, 100, 180, 260], 3, 'weapon', 0.82, 'Dao');
  assert.deepEqual(freshSpatialDetections([knife], 1_000, 2_500, 1_500), [knife]);
  assert.deepEqual(freshSpatialDetections([knife], 1_000, 2_501, 1_500), []);
  assert.deepEqual(freshSpatialDetections([knife], 2_000, 1_999, 1_500), []);
  assert.deepEqual(freshSpatialDetections([knife], 0, 100, 1_500), []);
});

test('hành động và che mặt phải gắn với một người, không nhận poster nền', () => {
  const person = detection([100, 50, 400, 600], 1, 'posture', 0.9, 'Đứng');
  const punch = detection([140, 120, 350, 430], 5, 'weapon', 0.88, 'Đấm');
  const faceCover = detection([180, 70, 270, 175], 0, 'weapon', 0.9, 'Che mặt');
  const posterPunch = detection([520, 100, 760, 420], 5, 'weapon', 0.95, 'Đấm');
  const posterMask = detection([600, 40, 700, 150], 0, 'weapon', 0.95, 'Che mặt');
  assert.deepEqual(
    filterDangerousDetections([punch, faceCover, posterPunch, posterMask], [], [person]),
    [punch, faceCover],
  );
});
