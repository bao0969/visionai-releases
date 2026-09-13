import assert from 'node:assert/strict';
import test from 'node:test';
import { computeRoi, roiBoxToFrame, roiWorthRunning, type RoiRequest } from './roi.ts';

/** A 1920x1080 camera working at 960x540, which is what the detection loop does. */
const base: Omit<RoiRequest, 'person'> = {
  frameWidth: 960,
  frameHeight: 540,
  sourceWidth: 1920,
  sourceHeight: 1080,
  inputSize: 640,
};

const person = { x1: 400, y1: 200, x2: 460, y2: 400 };

test('crop được lấy từ khung gốc, không phải khung đã giảm kích thước', () => {
  const roi = computeRoi({ ...base, person });
  assert.ok(roi);
  // The person box is in 960-wide coordinates; the crop must be in 1920-wide ones.
  assert.ok(roi.source.x1 >= 2 * (person.x1 - 60), `x1 quá nhỏ: ${roi.source.x1}`);
  assert.ok(roi.source.x2 > 2 * person.x1, 'phải nhân theo tỉ lệ khung gốc');
  assert.ok(roi.source.x2 <= base.sourceWidth);
  assert.ok(roi.source.y2 <= base.sourceHeight);
});

test('chỉ giữ phần thân trên, nơi tay và vật cầm nằm', () => {
  const roi = computeRoi({ ...base, person, marginFraction: 0 });
  assert.ok(roi);
  const keptHeightInFrame = (roi.source.y2 - roi.source.y1) / 2;
  const personHeight = person.y2 - person.y1;
  assert.ok(keptHeightInFrame < personHeight, 'không crop cả chân');
  assert.equal(Math.round(keptHeightInFrame), Math.round(personHeight * 0.65));
});

test('báo độ phóng đại để bên gọi biết crop có đáng chạy hay không', () => {
  const small = computeRoi({ ...base, person });
  assert.ok(small);
  // 60x200 in a 960-wide frame: the crop gives the model far more detail than the
  // whole 1920x1080 frame letterboxed into 640.
  assert.ok(small.magnification > 3, `magnification quá nhỏ: ${small.magnification}`);
  assert.equal(roiWorthRunning(small, person, base.frameWidth), true);

  // Someone filling the frame gains nothing from a crop.
  const huge = { x1: 0, y1: 0, x2: 960, y2: 540 };
  const large = computeRoi({ ...base, person: huge });
  assert.ok(large);
  assert.ok(large.magnification < 1.6, `magnification quá lớn: ${large.magnification}`);
  assert.equal(roiWorthRunning(large, huge, base.frameWidth), false);
});

test('box trong crop được map đúng về toạ độ khung làm việc', () => {
  const roi = computeRoi({ ...base, person, marginFraction: 0 });
  assert.ok(roi);
  // A detection covering the whole drawn area must map back to the crop itself.
  const full = {
    x1: roi.padX,
    y1: roi.padY,
    x2: roi.padX + roi.drawWidth,
    y2: roi.padY + roi.drawHeight,
  };
  const mapped = roiBoxToFrame(roi, full, base);
  assert.ok(Math.abs(mapped.x1 - person.x1) < 1, `x1: ${mapped.x1} vs ${person.x1}`);
  assert.ok(Math.abs(mapped.y1 - person.y1) < 1, `y1: ${mapped.y1} vs ${person.y1}`);
  assert.ok(Math.abs(mapped.x2 - person.x2) < 1, `x2: ${mapped.x2} vs ${person.x2}`);
  const expectedY2 = person.y1 + (person.y2 - person.y1) * 0.65;
  assert.ok(Math.abs(mapped.y2 - expectedY2) < 1, `y2: ${mapped.y2} vs ${expectedY2}`);
});

test('map ngược giữ đúng vị trí tương đối của vật nhỏ trong crop', () => {
  const roi = computeRoi({ ...base, person, marginFraction: 0 });
  assert.ok(roi);
  // A box in the middle of the drawn region must land in the middle of the crop,
  // not at the middle of the whole frame.
  const centre = {
    x1: roi.padX + roi.drawWidth * 0.45,
    y1: roi.padY + roi.drawHeight * 0.45,
    x2: roi.padX + roi.drawWidth * 0.55,
    y2: roi.padY + roi.drawHeight * 0.55,
  };
  const mapped = roiBoxToFrame(roi, centre, base);
  const expectedCentreX = person.x1 + (person.x2 - person.x1) / 2;
  assert.ok(Math.abs((mapped.x1 + mapped.x2) / 2 - expectedCentreX) < 1);
  assert.ok(mapped.x1 > person.x1 && mapped.x2 < person.x2);
});

test('khung làm việc bằng khung gốc thì map ngược là đồng nhất', () => {
  const native = { ...base, frameWidth: 1920, frameHeight: 1080 };
  const roi = computeRoi({ ...native, person: { x1: 800, y1: 400, x2: 920, y2: 800 }, marginFraction: 0 });
  assert.ok(roi);
  const mapped = roiBoxToFrame(roi, {
    x1: roi.padX, y1: roi.padY, x2: roi.padX + roi.drawWidth, y2: roi.padY + roi.drawHeight,
  }, native);
  assert.ok(Math.abs(mapped.x1 - 800) < 1);
  assert.ok(Math.abs(mapped.x2 - 920) < 1);
});

test('box người suy biến hoặc kích thước không hợp lệ trả null', () => {
  assert.equal(computeRoi({ ...base, person: { x1: 100, y1: 100, x2: 100, y2: 200 } }), null);
  assert.equal(computeRoi({ ...base, person, sourceWidth: 0 }), null);
  assert.equal(roiWorthRunning(null, person, base.frameWidth), false);
});

test('crop bị cắt ở biên khung hình, không vượt ra ngoài', () => {
  const edge = { x1: 930, y1: 10, x2: 960, y2: 210 };
  const roi = computeRoi({ ...base, person: edge });
  assert.ok(roi);
  assert.ok(roi.source.x2 <= base.sourceWidth);
  assert.ok(roi.source.y1 >= 0);
});
