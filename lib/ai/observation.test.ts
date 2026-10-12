import assert from 'node:assert/strict';
import test from 'node:test';

import type { Detection } from '../../app/vision.ts';
import type { HandPoint } from './hand-evidence.ts';
import { describeKnives, describePhones } from './observation.ts';

const box = (x1: number, y1: number, x2: number, y2: number, classId: number, group: Detection['group'], extra: Partial<Detection> = {}): Detection => ({
  x1, y1, x2, y2, classId, group, score: 0.6, label: '', ...extra,
});
const seated = box(100, 100, 300, 500, 0, 'posture', { trackId: 7 }); // 400 px tall
const hand = (x: number, y: number): HandPoint[] => [0, 1, 2, 3].map((k) => ({ x: x + k * 3, y: y + k * 3 }));

test('không có pose thì quy tắc hộp như cũ', () => {
  const phone = box(180, 200, 210, 240, 67, 'phone');
  assert.equal(describePhones([phone], [seated])[0].association, 'held_candidate');
  assert.equal(describePhones([phone], [seated], () => null)[0].association, 'held_candidate');
});

test('điện thoại thấp trong lòng, ngoài vùng hộp, nhưng nằm trong tay: held', () => {
  const lapPhone = box(170, 470, 200, 498, 67, 'phone');
  assert.equal(describePhones([lapPhone], [seated])[0].association, 'visible_only');
  const handsFor = () => [hand(175, 480), hand(260, 300)];
  const [observed] = describePhones([lapPhone], [seated], handsFor);
  assert.equal(observed.association, 'held_candidate');
  assert.equal(observed.ownerTrackId, 7);
});

test('thấy rõ hai tay đều xa điện thoại: chỉ near_person, không tính là cầm', () => {
  const phoneOnShoulder = box(150, 110, 175, 140, 67, 'phone');
  const handsFor = () => [hand(150, 420), hand(260, 430)];
  assert.equal(describePhones([phoneOnShoulder], [seated], handsFor)[0].association, 'near_person');
});

test('dao giả trên trần trên đầu người ngồi: hai tay thấp thì không phải cầm dao', () => {
  // Inside the box rule's reach (top of the box), but both visible hands are low.
  const seam = box(190, 100, 215, 140, 0, 'knife');
  assert.equal(describeKnives([seam], [seated])[0].association, 'held_candidate');
  const handsFor = () => [hand(160, 400), hand(260, 410)];
  assert.equal(describeKnives([seam], [seated], handsFor)[0].association, 'near_person');
});

test('dao cầm chìa sang một bên, ngoài vùng với của hộp, nằm trong tay: held', () => {
  const sideKnife = box(330, 300, 350, 380, 0, 'knife');
  assert.notEqual(describeKnives([sideKnife], [seated])[0].association, 'held_candidate');
  const handsFor = () => [hand(325, 330), hand(180, 400)];
  const [observed] = describeKnives([sideKnife], [seated], handsFor);
  assert.equal(observed.association, 'held_candidate');
  assert.equal(observed.ownerTrackId, 7);
});

test('một tay khuất thì chưa đủ để hạ dao xuống near_person', () => {
  const seam = box(190, 100, 215, 140, 0, 'knife');
  const handsFor = () => [hand(160, 400), []];
  assert.equal(describeKnives([seam], [seated], handsFor)[0].association, 'held_candidate');
});
