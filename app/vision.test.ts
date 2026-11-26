import assert from 'node:assert/strict';
import test from 'node:test';
import {
  associateKnivesToPeople,
  associatePhonesToPeople,
  classifyPhoneUse,
  confirmAcrossScans,
  confirmSpatialDetections,
  createModelSession,
  createScanConfirmationState,
  dangerEvidenceKey,
  decodeDetections,
  deduplicatePeople,
  dropPhonesOnKnives,
  intersectionOverSmaller,
  intersectionOverUnion,
  nonMaxSuppression,
  filterDangerousDetections,
  filterKnifeDetections,
  freshSpatialDetections,
  InferenceTimeoutError,
  inferCoarsePosture,
  filterDeskPeople,
  objectEvidenceKey,
  personsHoldingKnife,
  postureOf,
  probeSessionShape,
  releaseSessions,
  sameDangerEvidence,
  selectClosePhoneFallback,
  withInferenceTimeout,
  type Detection,
  type ModelKey,
  type ManifestEntry,
  type OrtSession,
} from './vision.ts';

test('inference timeout có kiểu riêng vì công việc nền vẫn chưa bị huỷ', async () => {
  const never = new Promise<never>(() => undefined);
  await assert.rejects(
    withInferenceTimeout(never, 5),
    (error: unknown) => error instanceof InferenceTimeoutError,
  );
});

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

test('dao v2 ở score 0.32 đi qua decode, lọc và xác nhận bằng ngưỡng manifest 0.20', () => {
  const spec: ManifestEntry = {
    url: '/models/knife/model.onnx', externalData: [], classes: ['Dao'],
    threshold: 0.20, inputSize: 512,
  };
  const decoded = decodeDetections({
    data: new Float32Array([160, 200, 30, 80, 0.32]), dims: [1, 5, 1],
    scale: 1, padX: 0, padY: 0, sourceWidth: 512, sourceHeight: 512,
  }, spec, 'knife');
  assert.equal(decoded.length, 1);
  const filtered = filterKnifeDetections(decoded, spec.threshold);
  assert.equal(filtered.length, 1, 'không lọc lần hai ở ngưỡng v1 0.45');
  let scans = confirmAcrossScans(createScanConfirmationState(), { frameId: 1, detections: filtered });
  assert.equal(scans.confirmed.length, 0, 'một scan vẫn chưa xác nhận');
  scans = confirmAcrossScans(scans, { frameId: 2, detections: filtered });
  assert.equal(scans.confirmed.length, 1);
});

test('lọc dao giữ ngưỡng v1 khi không truyền manifest và loại score dưới ngưỡng v2', () => {
  const low = detection([100, 100, 130, 180], 0, 'knife', 0.19, 'Dao');
  const v2 = detection([200, 100, 230, 180], 0, 'knife', 0.32, 'Dao');
  const v1 = detection([300, 100, 330, 180], 0, 'knife', 0.60, 'Dao');
  assert.deepEqual(filterKnifeDetections([low, v2, v1]), [v1]);
  assert.deepEqual(filterKnifeDetections([low, v2, v1], 0.20), [v2, v1]);
});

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

test('người bị che khuất thành dải hẹp được báo là chưa rõ tư thế, không đọc thành đứng', () => {
  // Real-world box reported by a user: a person sitting at a desk far from a
  // wide-angle camera, with the desk/monitor cutting off everything below
  // the shoulders. The visible sliver is 55x145px in a ~1280px-wide frame -
  // narrow enough that its own height/width ratio (2.6) clears the standing
  // cutoff (1.55) even though the person is sitting, because occlusion
  // narrows the box far more than it shortens it.
  //
  // It is equally wrong to call it sitting, which is what this used to do: the
  // aspect ratio was set by where the desk cut the box, so it carries no posture
  // evidence at all. "Unknown" keeps it out of the sitting-with-phone
  // confirmation instead of feeding it a claim nothing supports.
  const occludedSitter = detection([1042, 470, 1097, 615], 0, 'posture', 0.9, 'person');
  const [result] = inferCoarsePosture([occludedSitter], 1.55, { width: 1280, height: 720 });
  assert.equal(result.posture, 'unknown');
  assert.equal(result.label, 'Chưa rõ tư thế');
  assert.equal(postureOf(result), 'unknown');
});

test('người bị cắt ở bất kỳ mép khung nào không được suy ra ngồi hoặc đứng', () => {
  const frame = { width: 640, height: 480 };
  const boxes: Array<[number, number, number, number]> = [
    [0, 20, 410, 465],     // Người đứng sát camera: phần thân nằm ngoài mép trái.
    [200, 0, 420, 470],    // Đầu ở ngoài mép trên.
    [250, 20, 640, 470],  // Phần thân nằm ngoài mép phải.
    [200, 20, 420, 480],  // Chân nằm ngoài mép dưới.
    [3, 20, 410, 465],     // Tọa độ detector lệch vài pixel khỏi mép trái.
  ];
  const people = inferCoarsePosture(boxes.map((box) => detection(box, 0, 'posture')), 2.3, frame);
  for (const person of people) {
    assert.equal(postureOf(person), 'unknown');
    assert.equal(person.label, 'Chưa rõ tư thế');
  }
});

test('tư thế chưa rõ không được tính là ngồi khi phân loại hành vi điện thoại', () => {
  const farPerson = detection([1042, 470, 1097, 615], 0, 'posture', 0.9, 'person');
  const [resolved] = inferCoarsePosture([farPerson], 1.55, { width: 1280, height: 720 });
  const phone = detection([1050, 500, 1070, 540], 0, 'phone');
  const classified = classifyPhoneUse([phone], [resolved]);
  assert.equal(classified.sitting, false, 'không được cảnh báo ngồi cầm điện thoại trên bằng chứng này');
  assert.equal(classified.unknown, true);
});

test('detection cũ không có trường posture vẫn đọc được theo classId', () => {
  assert.equal(postureOf(detection([0, 0, 10, 20], 1, 'posture')), 'standing');
  assert.equal(postureOf(detection([0, 0, 10, 20], 0, 'posture')), 'sitting');
});

test('một con dao chỉ thuộc về một người, không nhân đôi khi hai người đứng gần', () => {
  const left = detection([100, 100, 300, 600], 1, 'posture', 0.9, 'Đứng');
  const right = detection([280, 100, 480, 600], 1, 'posture', 0.9, 'Đứng');
  const knife = detection([290, 200, 330, 260], 0, 'knife', 0.8, 'Dao');
  const holders = personsHoldingKnife([knife], [left, right]);
  assert.equal(holders.length, 1, 'trước đây một con dao sinh ra hai ứng viên cầm dao');
});

test('dao trên bàn trước mặt người là near_person, không phải held_candidate', () => {
  const person = detection([100, 100, 300, 600], 1, 'posture', 0.9, 'Đứng');
  // Below the reach region: on a desk in front of them, not in their hands.
  const knifeOnDesk = detection([150, 520, 260, 560], 0, 'knife', 0.8, 'Dao');
  const [association] = associateKnivesToPeople([knifeOnDesk], [person]);
  assert.equal(association.association, 'near_person');
  assert.deepEqual(personsHoldingKnife([knifeOnDesk], [person]), []);
});

test('vệt trần ngay trên đầu người ngồi không phải dao đang cầm (camera văn phòng 2026-10-12)', () => {
  // Boxes from frame 02:07:13 UTC: knife-v2 scored a ceiling seam 0.58 just
  // above the seated man's head, centre 8 px above his box.
  const seated = detection([111, 114, 307, 338], 0, 'posture', 0.8, 'Ngồi');
  const seam = detection([208, 88, 236, 125], 0, 'knife', 0.58, 'Dao');
  assert.notEqual(associateKnivesToPeople([seam], [seated])[0].association, 'held_candidate');
  assert.deepEqual(personsHoldingKnife([seam], [seated]), []);
  // A knife in his hand in front of the chest still counts.
  const inHand = detection([210, 200, 240, 260], 0, 'knife', 0.58, 'Dao');
  assert.equal(personsHoldingKnife([inHand], [seated]).length, 1);
});

test('hộp điện thoại nằm trên dao đã xác nhận là con dao đó (COCO đọc lưỡi dao thành điện thoại)', () => {
  // 08:57:15 ICT alert image: YOLO26n boxed the blade as a phone, knife-v2 boxed the same blade.
  const knife = detection([212, 133, 236, 190], 0, 'knife', 0.31, 'Dao');
  const phoneOnBlade = detection([210, 130, 240, 192], 67, 'phone', 0.62, 'cell phone');
  const phoneElsewhere = detection([400, 140, 425, 180], 67, 'phone', 0.62, 'cell phone');
  assert.deepEqual(dropPhonesOnKnives([phoneOnBlade, phoneElsewhere], [knife]), [phoneElsewhere]);
  assert.deepEqual(dropPhonesOnKnives([phoneOnBlade], []), [phoneOnBlade]);
  // Touching the knife box is not being the knife.
  const touching = detection([230, 180, 260, 240], 67, 'phone', 0.62, 'cell phone');
  assert.deepEqual(dropPhonesOnKnives([touching], [knife]), [touching]);
});

test('dao không có người nào gần là visible_only', () => {
  const person = detection([100, 100, 300, 600], 1, 'posture', 0.9, 'Đứng');
  const knifeElsewhere = detection([900, 100, 940, 160], 0, 'knife', 0.8, 'Dao');
  const [association] = associateKnivesToPeople([knifeElsewhere], [person]);
  assert.equal(association.association, 'visible_only');
  assert.equal(association.person, null);
});

test('khóa bằng chứng của dao ổn định khi rung nhẹ, đổi khi sang vật khác', () => {
  const knife = detection([200, 200, 260, 240], 0, 'knife', 0.8, 'Dao');
  const jittered = detection([203, 202, 263, 242], 0, 'knife', 0.79, 'Dao');
  const elsewhere = detection([700, 200, 760, 240], 0, 'knife', 0.8, 'Dao');
  assert.equal(objectEvidenceKey(knife, 'knife'), objectEvidenceKey(jittered, 'knife'));
  assert.notEqual(objectEvidenceKey(knife, 'knife'), objectEvidenceKey(elsewhere, 'knife'));
});

test('decode hai nhánh từ một lần chạy cho kết quả như chạy hai lần', () => {
  // Two channel-first YOLO points: one that is clearly a person, one that is
  // clearly a phone. Decoding the same tensor twice with each branch's own
  // allowlist must produce exactly what two separate runs produced - in
  // particular the phone point must survive, which a single combined-allowlist
  // argmax pass would lose wherever "person" scores higher at the same point.
  const classes = ['person', ...Array.from({ length: 66 }, (_item, index) => `c${index + 1}`), 'cell phone'];
  const spec = { url: '', externalData: [], classes, threshold: 0.22, inputSize: 640 };
  const attributes = classes.length + 4;
  const points = 2;
  const data = new Float32Array(attributes * points);
  const put = (attribute: number, point: number, value: number) => { data[attribute * points + point] = value; };
  // Point 0: a person box. Point 1: a phone box that also has some person score.
  put(0, 0, 100); put(1, 0, 200); put(2, 0, 80); put(3, 0, 300); put(4, 0, 0.91);
  put(0, 1, 130); put(1, 1, 150); put(2, 1, 20); put(3, 1, 40);
  put(4, 1, 0.40); put(4 + 67, 1, 0.31);
  const raw = {
    data, dims: [1, attributes, points], scale: 1, padX: 0, padY: 0, sourceWidth: 640, sourceHeight: 480,
  };

  const people = decodeDetections(raw, { ...spec, threshold: 0.30 }, 'posture', new Set([0]));
  const phones = decodeDetections(raw, { ...spec, threshold: 0.22 }, 'phone', new Set([67]));
  assert.equal(people.length, 2, 'cả hai điểm đều vượt ngưỡng người 0.30');
  assert.equal(phones.length, 1, 'điểm điện thoại không bị argmax của lớp người che mất');
  assert.equal(phones[0].classId, 67);
  assert.equal(Number(phones[0].score.toFixed(2)), 0.31);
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

test('khung lồng trong khung khác là một người, không phải hai', () => {
  // From a production screenshot: one person close to the camera carried a
  // full-body box and two smaller boxes nested inside it, and the crowd rule
  // counted them as separate people. IoU cannot see this — the nested pair
  // below scores about 0.3 — so containment has to.
  const wholeBody = detection([200, 100, 500, 900], 1, 'posture', 0.9, 'Đứng');
  const torsoInside = detection([260, 150, 440, 480], 1, 'posture', 0.7, 'Đứng');
  assert.ok(intersectionOverUnion(wholeBody, torsoInside) < 0.55, 'IoU alone would keep both');
  assert.deepEqual(deduplicatePeople([wholeBody, torsoInside]), [wholeBody]);
});

test('hai người thật đứng chồng nhau vẫn phải được giữ cả hai', () => {
  // The trade-off this threshold is set against. Someone standing behind
  // someone else overlaps heavily, and dropping them would be a person the
  // system stopped seeing — a far worse failure than an extra box.
  const front = detection([200, 100, 400, 900], 1, 'posture', 0.9, 'Đứng');
  const behind = detection([330, 120, 520, 880], 1, 'posture', 0.8, 'Đứng');
  const kept = deduplicatePeople([front, behind]);
  assert.equal(kept.length, 2);
});

test('người bị che 80–95% sau người khác vẫn được giữ', () => {
  // A second person mostly covered by a nearer, larger box: about 89% of the
  // smaller box is inside the larger one and IoU is about 0.2. The old 0.8
  // containment threshold deleted this person; 0.95 keeps both.
  const near = detection([100, 100, 500, 900], 1, 'posture', 0.9, 'Đứng');
  const partlyHidden = detection([80, 300, 260, 700], 1, 'posture', 0.6, 'Đứng');
  const covered = intersectionOverSmaller(near, partlyHidden);
  assert.ok(covered > 0.8 && covered < 0.95, `IoS ${covered}`);
  assert.equal(deduplicatePeople([near, partlyHidden]).length, 2);
});

test('người ngồi phía sau, khung nhỏ nằm trọn trong khung người gần camera, vẫn được giữ', () => {
  // Office Imou camera, 2026-10-22: a man at the next desk (0.46) sat entirely
  // inside the seated man in front of him (0.88) and was deleted as a duplicate.
  // His box is about 11% of the nearer one, far below a nested body part.
  const seatedNear = detection([613, 162, 852, 453], 0, 'posture', 0.88, 'Ngồi');
  const deskBehind = detection([771, 308, 849, 406], 0, 'posture', 0.46, 'Ngồi');
  assert.equal(intersectionOverSmaller(seatedNear, deskBehind), 1);
  assert.equal(deduplicatePeople([seatedNear, deskBehind]).length, 2);
});

test('khung nằm gần trọn (>95%) trong khung khác vẫn là một người', () => {
  const wholeBody = detection([100, 100, 500, 900], 1, 'posture', 0.9, 'Đứng');
  const nearlyInside = detection([95, 150, 275, 550], 1, 'posture', 0.7, 'Đứng');
  assert.ok(intersectionOverSmaller(wholeBody, nearlyInside) > 0.95);
  assert.deepEqual(deduplicatePeople([wholeBody, nearlyInside]), [wholeBody]);
});

test('ngưỡng chứa đựng đo theo khung nhỏ hơn', () => {
  const big = detection([0, 0, 400, 400], 1, 'posture', 0.9, 'Đứng');
  const smallInside = detection([100, 100, 200, 200], 1, 'posture', 0.5, 'Đứng');
  assert.equal(intersectionOverSmaller(big, smallInside), 1);
  const apart = detection([900, 900, 1000, 1000], 1, 'posture', 0.5, 'Đứng');
  assert.equal(intersectionOverSmaller(big, apart), 0);
});

test('ứng viên nguy hiểm phải khớp cùng vật thể ở hai lần quét thật', () => {
  const first = detection([100, 100, 180, 260], 3, 'weapon', 0.82, 'Dao');
  const sameKnife = detection([105, 104, 184, 264], 3, 'weapon', 0.80, 'Dao');
  const unrelatedKnife = detection([500, 120, 580, 280], 3, 'weapon', 0.91, 'Dao');
  const wrongClass = detection([104, 103, 185, 265], 8, 'weapon', 0.91, 'Cầm vũ khí');
  assert.deepEqual(confirmSpatialDetections([first], [sameKnife, unrelatedKnife, wrongClass]), [sameKnife]);
});

// The knife worker answers every ~800ms and the loop reads its newest scan every
// ~90ms. Confirming "this read" against "the previous read" let one scan confirm
// itself from its second read on.
test('một lần quét đọc lại nhiều lần không tự xác nhận chính nó', () => {
  const knife = detection([100, 100, 180, 260], 0, 'knife', 0.8, 'Dao');
  let state = createScanConfirmationState();
  state = confirmAcrossScans(state, { frameId: 10, detections: [knife] });
  assert.deepEqual(state.confirmed, []);
  for (let read = 0; read < 8; read += 1) {
    state = confirmAcrossScans(state, { frameId: 10, detections: [knife] });
    assert.deepEqual(state.confirmed, [], `lần đọc lại ${read + 1} vẫn là cùng một lần quét`);
  }
  const again = detection([104, 103, 184, 263], 0, 'knife', 0.78, 'Dao');
  state = confirmAcrossScans(state, { frameId: 11, detections: [again] });
  assert.deepEqual(state.confirmed, [again], 'lần quét thứ hai ở cùng vị trí mới xác nhận');
});

test('hai lần thấy trong ba lần quét: một lần bỏ sót ở giữa vẫn xác nhận', () => {
  const knife = (x: number) => detection([x, 100, x + 80, 260], 0, 'knife', 0.8, 'Dao');
  let state = createScanConfirmationState();
  state = confirmAcrossScans(state, { frameId: 1, detections: [knife(100)] });
  state = confirmAcrossScans(state, { frameId: 2, detections: [] });
  state = confirmAcrossScans(state, { frameId: 3, detections: [knife(104)] });
  assert.equal(state.confirmed.length, 1);
  // Two misses in a row: the sighting before them is too old to pair with.
  state = confirmAcrossScans(state, { frameId: 4, detections: [] });
  state = confirmAcrossScans(state, { frameId: 5, detections: [] });
  state = confirmAcrossScans(state, { frameId: 6, detections: [knife(104)] });
  assert.deepEqual(state.confirmed, []);
});

test('không có lần quét nào cho khung hình này thì không còn gì được xác nhận', () => {
  const knife = detection([100, 100, 180, 260], 0, 'knife', 0.8, 'Dao');
  let state = createScanConfirmationState();
  state = confirmAcrossScans(state, { frameId: 1, detections: [knife] });
  state = confirmAcrossScans(state, { frameId: 2, detections: [knife] });
  assert.equal(state.confirmed.length, 1);
  state = confirmAcrossScans(state, null);
  assert.deepEqual(state.confirmed, []);
  state = confirmAcrossScans(state, { frameId: 3, detections: [knife] });
  assert.deepEqual(state.confirmed, [], 'lịch sử trước khoảng không đánh giá không được dùng');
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

// --- vòng đời session ONNX khi bước chạy thử thất bại ---

const fakeOrt = {
  Tensor: class {
    type: string;
    data: Float32Array;
    dims: readonly number[];
    constructor(type: string, data: Float32Array, dims: readonly number[]) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
  },
} as unknown as Parameters<typeof probeSessionShape>[0];

function sessionStub(overrides: Record<string, unknown>) {
  return {
    inputNames: ['images'],
    outputNames: ['output0'],
    run: async () => ({ output0: { dims: [1, 5, 8400] } }),
    ...overrides,
  } as unknown as OrtSession;
}

test('probeSessionShape trả hình dạng thật khi session chạy được', async () => {
  const probe = await probeSessionShape(fakeOrt, sessionStub({}), 512);
  assert.deepEqual(probe.inputShape, [1, 3, 512, 512]);
  assert.deepEqual(probe.outputDims, [1, 5, 8400]);
});

test('probeSessionShape ném lỗi kèm cause thay vì nuốt lỗi của session.run', async () => {
  const cause = new Error('ORT run failed: invalid graph');
  const session = sessionStub({ run: async () => { throw cause; } });
  await assert.rejects(
    probeSessionShape(fakeOrt, session, 512),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'SessionProbeError');
      assert.match(error.message, /invalid graph/);
      assert.equal(error.cause, cause);
      return true;
    },
  );
});

test('probeSessionShape ném lỗi khi kết quả chạy thử không có tensor output', async () => {
  const session = sessionStub({ run: async () => ({}) });
  await assert.rejects(probeSessionShape(fakeOrt, session, 512), /output0/);
});

test('probeSessionShape ném lỗi khi session không khai báo input hoặc output', async () => {
  await assert.rejects(probeSessionShape(fakeOrt, sessionStub({ inputNames: [] }), 512), /input/);
  await assert.rejects(probeSessionShape(fakeOrt, sessionStub({ outputNames: [] }), 512), /output/);
});

test('session dùng chung cho phone và posture chỉ được giải phóng một lần khi dừng', async () => {
  let releases = 0;
  const shared = sessionStub({ release: async () => { releases += 1; } });
  const knife = sessionStub({ release: async () => { releases += 1; } });
  // sessionsRef giữ cùng một object dưới hai khoá vì ensureModel tái sử dụng
  // session khi hai model trỏ về cùng một URL.
  await releaseSessions([shared, shared, knife, undefined]);
  assert.equal(releases, 2);
});

test('một session từ chối giải phóng không chặn việc giải phóng các session còn lại', async () => {
  let released = 0;
  const stubborn = sessionStub({ release: async () => { throw new Error('WebGPU device lost'); } });
  const healthy = sessionStub({ release: async () => { released += 1; } });
  await releaseSessions([stubborn, healthy]);
  assert.equal(released, 1);
});

test('worker WASM chỉ tạo một session; bước probe duy nhất thuộc caller', async () => {
  let createCalls = 0;
  let runCalls = 0;
  const workerSession = sessionStub({ run: async () => {
    runCalls += 1;
    return { output0: { dims: [1, 5, 1] } } as never;
  } });
  const runtime = {
    env: { wasm: { proxy: true } },
    Tensor: fakeOrt.Tensor,
    InferenceSession: {
      create: async () => {
        createCalls += 1;
        return workerSession;
      },
    },
  } as unknown as Parameters<typeof createModelSession>[0];
  const spec = {
    url: '/models/test/model.onnx',
    externalData: [],
    classes: ['test'],
    threshold: 0.5,
    inputSize: 32,
  };

  const loaded = await createModelSession(runtime, spec, false);

  assert.equal(loaded.session, workerSession);
  assert.equal(loaded.backend, 'CPU');
  assert.equal(createCalls, 1);
  assert.equal(runCalls, 0);
});

test('mỗi backend nhận bản sao model riêng khi WebGPU thất bại', async () => {
  const original = new Uint8Array([1, 2, 3, 4]);
  const received: Uint8Array[] = [];
  const cpuSession = sessionStub({});
  const runtime = {
    env: { wasm: { proxy: false } },
    Tensor: fakeOrt.Tensor,
    InferenceSession: {
      create: async (model: Uint8Array, options: { executionProviders: string[] }) => {
        received.push(model);
        if (options.executionProviders[0] === 'webgpu') {
          structuredClone(model.buffer, { transfer: [model.buffer] });
          throw new Error('WebGPU device lost');
        }
        assert.deepEqual([...model], [1, 2, 3, 4]);
        return cpuSession;
      },
    },
  } as unknown as Parameters<typeof createModelSession>[0];
  const spec = {
    url: '/models/test/model.onnx',
    externalData: [],
    classes: ['test'],
    threshold: 0.5,
    inputSize: 32,
  };

  const loaded = await createModelSession(runtime, spec, true, original);

  assert.equal(loaded.session, cpuSession);
  assert.equal(received.length, 2);
  assert.notEqual(received[0], received[1]);
  assert.equal(received[0].byteLength, 0);
  assert.deepEqual([...received[1]], [1, 2, 3, 4]);
  assert.deepEqual([...original], [1, 2, 3, 4]);
});

/** The decoder as it was before it read only the allowed classes: every class
 * tested against the set, in order. Kept here as the reference the faster loop
 * has to match exactly. */
function referenceDecode(
  raw: Parameters<typeof decodeDetections>[0],
  spec: ManifestEntry,
  group: ModelKey,
  allowedClassIds?: Set<number>,
) {
  const { data, dims, scale, padX, padY, sourceWidth, sourceHeight } = raw;
  const channelFirst = dims[1] === spec.classes.length + 4;
  const attributes = channelFirst ? dims[1] : dims[2];
  const points = channelFirst ? dims[2] : dims[1];
  const at = (attribute: number, point: number) =>
    channelFirst ? Number(data[attribute * points + point]) : Number(data[point * attributes + attribute]);
  const kept: Detection[] = [];
  for (let point = 0; point < points; point += 1) {
    let classId = -1;
    let score = 0;
    for (let candidateClass = 0; candidateClass < spec.classes.length; candidateClass += 1) {
      if (allowedClassIds && !allowedClassIds.has(candidateClass)) continue;
      const candidateScore = at(candidateClass + 4, point);
      if (candidateScore > score) { score = candidateScore; classId = candidateClass; }
    }
    if (classId < 0 || score < spec.threshold) continue;
    const [cx, cy, w, h] = [at(0, point), at(1, point), at(2, point), at(3, point)];
    const x1 = Math.max(0, (cx - w / 2 - padX) / scale);
    const y1 = Math.max(0, (cy - h / 2 - padY) / scale);
    const x2 = Math.min(sourceWidth, (cx + w / 2 - padX) / scale);
    const y2 = Math.min(sourceHeight, (cy + h / 2 - padY) / scale);
    if (x2 <= x1 || y2 <= y1) continue;
    kept.push({ x1, y1, x2, y2, score, classId, label: spec.classes[classId], group });
  }
  return kept;
}

test('reading only allowed classes decodes exactly what the full class scan did', () => {
  let seed = 7;
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31; return seed / 2 ** 31; };
  const classes = Array.from({ length: 12 }, (_, id) => `c${id}`);
  const spec: ManifestEntry = { url: '/m.onnx', externalData: [], classes, threshold: 0.3, inputSize: 64 };
  const points = 300;
  const attributes = classes.length + 4;
  for (const channelFirst of [true, false]) {
    const data = new Float32Array(points * attributes);
    for (let point = 0; point < points; point += 1) {
      const values = [random() * 64, random() * 64, 2 + random() * 20, 2 + random() * 20,
        ...classes.map(() => (random() < 0.15 ? 0.5 : Math.round(random() * 10) / 10))];
      if (point % 37 === 0) values[4 + 3] = Number.NaN;
      values.forEach((value, attribute) => {
        data[channelFirst ? attribute * points + point : point * attributes + attribute] = value;
      });
    }
    const raw = {
      data, dims: channelFirst ? [1, attributes, points] : [1, points, attributes],
      scale: 0.5, padX: 3, padY: 5, sourceWidth: 120, sourceHeight: 110,
    };
    for (const allowed of [undefined, new Set([0]), new Set([5, 2]), new Set([11, 3, 40, -1, 2.5])]) {
      const produced = decodeDetections(raw, spec, 'phone', allowed);
      const expected = referenceDecode(raw, spec, 'phone', allowed);
      assert.ok(expected.length > 0);
      assert.deepEqual(produced, nonMaxSuppression(expected));
    }
  }
});

test('webcam trên bàn: người sát camera bị cắt mép dưới được GIẢ ĐỊNH ngồi (không phải nhận dạng)', () => {
  const frame = { width: 960, height: 540 };
  // Measured layout from the UGREEN 4K webcam: head inside, box cut at the bottom (and right).
  const seated = detection([308, 120, 642, 540], 0, 'posture', 0.9, 'person');
  const seatedCutRight = detection([313, 70, 960, 540], 0, 'posture', 0.94, 'person');
  for (const box of [seated, seatedCutRight]) {
    const [desk] = inferCoarsePosture([box], 2.3, frame, { deskCamera: true });
    // Recognition has no body evidence: posture stays unknown, the desk setting is a separate assumption.
    assert.equal(desk.posture, 'unknown');
    assert.equal(desk.deskAssumedSitting, true);
    // The CCTV rule is unchanged for every other source.
    const [cctv] = inferCoarsePosture([box], 2.3, frame);
    assert.equal(cctv.posture, 'unknown');
  }
});

test('fall monitoring leaves clearly horizontal boxes unclassified even in desk mode', () => {
  const frame = { width: 960, height: 540 };
  const down = detection([300, 385, 880, 540], 0, 'posture', 0.87, 'person');
  const seated = detection([300, 120, 640, 500], 0, 'posture', 0.92, 'person');
  const [wide, upright] = inferCoarsePosture([down, seated], 2.3, frame, { deskCamera: true, fallMonitoring: true });
  assert.equal(wide.posture, 'unknown');
  assert.equal(wide.deskAssumedSitting, false);
  assert.equal(upright.posture, 'sitting');
});

test('fall monitoring does not infer sitting from a short box near the bottom of the frame', () => {
  const frame = { width: 960, height: 540 };
  const lowPartial = detection([410, 355, 535, 514], 0, 'posture', 0.9, 'person');
  const lowStanding = detection([680, 355, 745, 514], 0, 'posture', 0.9, 'person');
  const centered = detection([410, 220, 535, 379], 0, 'posture', 0.9, 'person');
  const desk = detection([350, 160, 750, 540], 0, 'posture', 0.9, 'person');
  const base = { deskCamera: true };
  const [unguarded] = inferCoarsePosture([lowPartial], 2.3, frame, base);
  const guarded = inferCoarsePosture([lowPartial, lowStanding, centered, desk], 2.3, frame, { ...base, fallMonitoring: true });

  assert.equal(unguarded.posture, 'sitting');
  assert.deepEqual(guarded.map(person => person.posture), ['unknown', 'standing', 'sitting', 'unknown']);
  assert.equal(guarded[0].deskAssumedSitting, false);
  assert.equal(guarded[3].deskAssumedSitting, true);
});

test('fall monitoring preserves the uncertain label for the three reported low camera boxes', () => {
  const frame = { width: 480, height: 270 };
  const lowBoxes = [
    detection([211, 180, 272, 262], 0, 'posture', 0.88, 'person'),
    detection([210, 177, 271, 254], 0, 'posture', 0.88, 'person'),
    detection([208, 164, 274, 247], 0, 'posture', 0.88, 'person'),
  ];
  for (const deskCamera of [false, true]) {
    const unguarded = inferCoarsePosture(lowBoxes, 2.3, frame, { deskCamera });
    const guarded = inferCoarsePosture(lowBoxes, 2.3, frame, { deskCamera, fallMonitoring: true });
    assert.deepEqual(unguarded.map(({ posture }) => posture), ['sitting', 'sitting', 'sitting']);
    assert.ok(guarded.every(({ posture, deskAssumedSitting }) => posture === 'unknown' && deskAssumedSitting === false));
  }
});

test('webcam trên bàn vẫn không đoán khi đầu ra ngoài mép trên, hộp nhỏ hoặc là mảnh hẹp', () => {
  const frame = { width: 960, height: 540 };
  const cases: Array<[number, number, number, number]> = [
    [300, 0, 700, 540],    // standing up in front of the desk: head above the top edge
    [700, 400, 800, 540],  // small figure cut at the bottom (background), under 40% of frame height
    [940, 100, 960, 540],  // sliver at the right edge
  ];
  for (const box of cases) {
    const [result] = inferCoarsePosture([detection(box, 0, 'posture', 0.9, 'person')], 2.3, frame, { deskCamera: true });
    assert.equal(result.posture, 'unknown', JSON.stringify(box));
    assert.notEqual(result.deskAssumedSitting, true, JSON.stringify(box));
  }
});

test('webcam trên bàn: vật bị cắt mép với điểm người yếu không bị tính là người', () => {
  const frame = { width: 960, height: 540 };
  const operator = detection([214, 141, 612, 540], 0, 'posture', 0.78, 'person');
  const clothesPile = detection([0, 62, 323, 533], 0, 'posture', 0.36, 'person');   // measured false box
  const clothesPileStrong = detection([55, 258, 323, 534], 0, 'posture', 0.57, 'person'); // 6 px short of the edge
  const farPerson = detection([700, 150, 780, 400], 0, 'posture', 0.4, 'person');    // fully visible, weak
  const weakestOperator = detection([214, 141, 612, 537], 0, 'posture', 0.69, 'person');
  assert.deepEqual(filterDeskPeople([operator, clothesPile, clothesPileStrong, farPerson, weakestOperator], frame),
    [operator, farPerson, weakestOperator]);
});

test('chế độ webcam trên bàn không suy ngồi khi chỉ bị cắt mép bên hoặc hộp cao hẹp (Codex 14:33)', () => {
  const frame = { width: 960, height: 540 };
  const cases: Array<[number, number, number, number]> = [
    [0, 40, 180, 530],    // Codex counterexample: standing, cut at the left edge only (ratio 2.72)
    [780, 40, 960, 530],  // the same at the right edge
    [400, 40, 600, 540],  // cut at the bottom but tall and narrow (ratio 2.5): standing close to the camera
  ];
  for (const box of cases) {
    const [result] = inferCoarsePosture([detection(box, 0, 'posture', 0.9, 'person')], 2.3, frame, { deskCamera: true });
    assert.notEqual(result.posture, 'sitting', JSON.stringify(box));
    assert.notEqual(result.deskAssumedSitting, true, JSON.stringify(box));
  }
  // Moving the side-cut box 20 px inside the frame gives the ordinary ratio verdict, never a desk shortcut.
  const [inside] = inferCoarsePosture([detection([20, 40, 200, 530], 0, 'posture', 0.9, 'person')], 2.3, frame, { deskCamera: true });
  assert.equal(inside.posture, 'standing');
});

test('điện thoại: người đứng gần camera dọc, chỉ bị cắt chân ở mép dưới, vẫn là đứng', () => {
  const frame = { width: 720, height: 1280 };
  // The owner's iPhone, 2026-10-22: full body except the shoes, ratio 3.9.
  const nearStanding = detection([337, 203, 602, 1278], 0, 'posture', 0.9, 'person');
  const [phone] = inferCoarsePosture([nearStanding], 2.3, frame, { deskCamera: true, bottomCutStanding: true });
  assert.equal(phone.posture, 'standing');
  assert.equal(phone.label, 'Đứng');
  // PC and laptop sources keep the old rule: a box cut at the edge stays unknown.
  const [pc] = inferCoarsePosture([nearStanding], 2.3, frame, { deskCamera: true });
  assert.equal(pc.posture, 'unknown');
});

test('điện thoại: hộp cắt mép dưới nhưng thấp/rộng, cắt mép bên, mất đầu hoặc mảnh hẹp không bị đoán là đứng', () => {
  const frame = { width: 720, height: 1280 };
  const cases: Array<[number, number, number, number]> = [
    [200, 500, 600, 1280],   // seated close-up cut at the bottom: ratio 1.95
    [0, 200, 250, 1280],     // cut at the left edge as well
    [470, 200, 720, 1280],   // cut at the right edge as well
    [300, 0, 500, 1280],     // head above the top edge
    [700, 300, 719, 1280],   // sliver
  ];
  for (const box of cases) {
    const [result] = inferCoarsePosture([detection(box, 0, 'posture', 0.9, 'person')], 2.3, frame, { bottomCutStanding: true });
    assert.notEqual(result.posture, 'standing', JSON.stringify(box));
  }
});
