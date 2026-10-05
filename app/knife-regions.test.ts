import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeScan,
  KNIFE_MAX_REGIONS,
  KNIFE_MAX_UPSCALE,
  knifeMinCropSide,
  knifeRegionBudget,
  planKnifeRegions,
  type ScanRegion,
} from './knife-regions.ts';
import type { Detection, ManifestEntry } from './vision-base.ts';

const person = (x1: number, y1: number, x2: number, y2: number, score = 0.8): Detection => ({
  x1, y1, x2, y2, score, classId: 1, label: 'Đứng', group: 'posture',
});

const frame = { frameWidth: 640, frameHeight: 480, sourceWidth: 640, sourceHeight: 480, inputSize: 512 };

const contains = (region: ScanRegion, x: number, y: number) =>
  x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height;

// --- Which pixels a scan looks at -------------------------------------------

test('không có người thì quét cả khung', () => {
  assert.deepEqual(planKnifeRegions({ ...frame, people: [], maxRegions: 3 }), [
    { x: 0, y: 0, width: 640, height: 480 },
  ]);
});

test('người nhỏ ở xa: quét vùng tay với tới quanh người trước, cả khung nếu còn lượt', () => {
  // ~110 px tall at 640x480: a person 4-5 m from a wide indoor camera.
  const someone = person(300, 150, 340, 260);
  const [region, ...rest] = planKnifeRegions({ ...frame, people: [someone], maxRegions: 3 });
  assert.deepEqual(rest, [{ x: 0, y: 0, width: 640, height: 480 }]);
  assert.deepEqual(planKnifeRegions({ ...frame, people: [someone], maxRegions: 1 }), [region]);
  assert.ok(region.width < 640 && region.height < 480, 'a crop, not the frame');
  // Every point a held knife's centre may occupy (associateKnivesToPeople:
  // x +-25% of width, y from -15% to +60% of height) is inside the crop.
  const w = 40;
  const h = 110;
  for (const [x, y] of [[300 - 0.25 * w, 150 - 0.15 * h], [340 + 0.25 * w, 150 + 0.60 * h]]) {
    assert.ok(contains(region, x, y), `(${x}, ${y}) inside ${JSON.stringify(region)}`);
  }
  // The point of the crop: the knife reaches the model 2x larger than in the
  // whole-frame scan, and never blown up past KNIFE_MAX_UPSCALE.
  const cropScale = Math.min(512 / region.width, 512 / region.height);
  assert.ok(cropScale >= 2 * (512 / 640), `scale ${cropScale}`);
  assert.ok(cropScale <= KNIFE_MAX_UPSCALE + 1e-9, `scale ${cropScale}`);
});

test('vùng cắt không phóng to quá 1.6 lần, kể cả người rất nhỏ sát mép khung', () => {
  // 3.2x crops found 28/57 lab knives against 55/57 whole-frame: blur, not detail.
  const [region] = planKnifeRegions({ ...frame, people: [person(0, 0, 12, 30)], maxRegions: 1 });
  assert.equal(knifeMinCropSide(512), 320);
  assert.ok(region.width >= 320 && region.height >= 320);
  assert.ok(region.x >= 0 && region.y >= 0);
  assert.ok(region.x + region.width <= 640 && region.y + region.height <= 480);
});

test('người chiếm gần hết khung: quét cả khung vì cắt không phóng to được gì', () => {
  assert.deepEqual(planKnifeRegions({ ...frame, people: [person(150, 20, 450, 470)], maxRegions: 3 }), [
    { x: 0, y: 0, width: 640, height: 480 },
  ]);
});

test('một người gần, một người xa: cả khung cho người gần, vùng cắt cho người xa', () => {
  const hd = { frameWidth: 1920, frameHeight: 1080, sourceWidth: 1920, sourceHeight: 1080, inputSize: 512 };
  const regions = planKnifeRegions({
    ...hd,
    people: [person(100, 0, 950, 1080, 0.9), person(1650, 400, 1710, 560, 0.7)],
    maxRegions: 3,
  });
  assert.equal(regions.length, 2);
  assert.deepEqual(regions[0], { x: 0, y: 0, width: 1920, height: 1080 });
  assert.ok(contains(regions[1], 1680, 480));
  assert.ok(regions[1].width <= 400);
});

test('hai người đứng sát nhau: gộp thành một vùng, không tốn hai lần chạy', () => {
  const regions = planKnifeRegions({
    ...frame,
    people: [person(200, 150, 240, 260), person(230, 155, 270, 262)],
    maxRegions: 1,
  });
  assert.equal(regions.length, 1);
  assert.ok(regions[0].width < 640);
  assert.ok(contains(regions[0], 205, 200) && contains(regions[0], 265, 200));
});

test('nhiều người hơn số vùng cho phép: lần lượt từng người qua các lần quét', () => {
  const hd = { frameWidth: 1920, frameHeight: 1080, sourceWidth: 1920, sourceHeight: 1080, inputSize: 512 };
  const people = [person(100, 300, 160, 460), person(900, 300, 960, 460), person(1700, 300, 1760, 460)];
  const seen = new Set<string>();
  for (let rotation = 0; rotation < 3; rotation += 1) {
    const regions = planKnifeRegions({ ...hd, people, maxRegions: 2, rotation });
    assert.equal(regions.length, 2);
    for (const region of regions) seen.add(JSON.stringify(region));
  }
  assert.equal(seen.size, 3, 'every person was scanned');
});

test('luồng lớn hơn khung chấm điểm: vùng cắt tính theo pixel của luồng', () => {
  const someone = person(200, 60, 400, 400);
  const [small] = planKnifeRegions({ ...frame, people: [someone], maxRegions: 1 });
  const [large] = planKnifeRegions({
    ...frame, sourceWidth: 1280, sourceHeight: 960, people: [someone], maxRegions: 1,
  });
  assert.ok(Math.abs(large.x - small.x * 2) <= 2 && Math.abs(large.width - small.width * 2) <= 2);
});

test('số vùng mỗi lần quét theo tốc độ máy, để kết quả không quá hạn 1.5 giây', () => {
  assert.equal(knifeRegionBudget(null), 2);
  assert.equal(knifeRegionBudget(250), KNIFE_MAX_REGIONS);
  assert.equal(knifeRegionBudget(420), 2);
  assert.equal(knifeRegionBudget(600), 1);
  assert.equal(knifeRegionBudget(2_000), 1);
});

// --- Mapping boxes back --------------------------------------------------------

const spec: ManifestEntry = { url: '', externalData: [], classes: ['Dao'], threshold: 0.2, inputSize: 512 };

/** A [1,5,N] output with one box per entry, in model-input pixels. */
function output(region: ScanRegion, boxes: Array<[number, number, number, number, number]>) {
  const points = 8;
  const data = new Float32Array(5 * points);
  boxes.forEach((box, point) => box.forEach((value, attribute) => { data[attribute * points + point] = value; }));
  const scale = Math.min(512 / region.width, 512 / region.height);
  return {
    region,
    data,
    dims: [1, 5, points],
    scale,
    padX: Math.floor((512 - Math.round(region.width * scale)) / 2),
    padY: Math.floor((512 - Math.round(region.height * scale)) / 2),
  };
}

test('hộp dao tìm trong vùng cắt được trả về đúng vị trí trên khung', () => {
  const region = { x: 100, y: 50, width: 256, height: 256 };
  // Input centre (128,128), 40x20 -> region (54,59)-(74,69) -> source
  // (154,109)-(174,119) -> frame at half the source size.
  const [knife, ...rest] = decodeScan([output(region, [[128, 128, 40, 20, 0.6]])], spec, 0.5);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [knife.x1, knife.y1, knife.x2, knife.y2].map((value) => Math.round(value * 10) / 10),
    [77, 54.5, 87, 59.5],
  );
  assert.equal(knife.group, 'knife');
});

test('một con dao nằm trong hai vùng chồng nhau chỉ tính một lần', () => {
  const left = { x: 0, y: 0, width: 256, height: 256 };
  const right = { x: 128, y: 0, width: 256, height: 256 };
  // The same knife at source (180,100)-(200,140) in both crops.
  const found = decodeScan([
    output(left, [[380, 240, 40, 80, 0.5]]),
    output(right, [[124, 240, 40, 80, 0.7]]),
  ], spec, 1);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].score - 0.7) < 1e-6);
});

test('dưới ngưỡng model thì không thành hộp', () => {
  assert.deepEqual(decodeScan([output({ x: 0, y: 0, width: 512, height: 512 }, [[100, 100, 20, 20, 0.15]])], spec, 1), []);
});
