import assert from 'node:assert/strict';
import test from 'node:test';

import { handEvidence, handPoints, type HandPoint } from './hand-evidence.ts';
import type { PoseLandmark } from './pose-posture.ts';

const person = { x1: 100, y1: 100, x2: 300, y2: 500 }; // 400 px tall

function landmarks(left: HandPoint | null, right: HandPoint | null, visibility = 0.9): PoseLandmark[] {
  const all: PoseLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0.1 }));
  for (const [side, at] of [[left, [15, 17, 19, 21]], [right, [16, 18, 20, 22]]] as const) {
    if (!side) continue;
    at.forEach((index, k) => { all[index] = { x: side.x + k * 4, y: side.y + k * 4, visibility }; });
  }
  return all;
}

test('chỉ lấy điểm tay nhìn thấy rõ; tay khuất là danh sách rỗng', () => {
  const [left, right] = handPoints(landmarks({ x: 150, y: 300 }, null));
  assert.equal(left.length, 4);
  assert.equal(right.length, 0);
  assert.deepEqual(handPoints(landmarks({ x: 150, y: 300 }, { x: 250, y: 300 }, 0.3)), [[], []]);
  assert.deepEqual(handPoints([]), [[], []]);
});

test('điện thoại trong lòng bàn tay là in-hand, kể cả khi thấp dưới vùng với của hộp người', () => {
  const hands = handPoints(landmarks({ x: 180, y: 460 }, { x: 260, y: 300 }));
  const phoneOnLap = { x1: 170, y1: 440, x2: 200, y2: 480 };
  assert.equal(handEvidence(phoneOnLap, hands, person), 'in-hand');
});

test('vệt trần trên đầu, hai tay đều ở dưới thấp và nhìn thấy: away', () => {
  const hands = handPoints(landmarks({ x: 160, y: 380 }, { x: 260, y: 390 }));
  const ceilingSeam = { x1: 190, y1: 60, x2: 215, y2: 98 };
  assert.equal(handEvidence(ceilingSeam, hands, person), 'away');
});

test('một tay khuất thì không đủ để nói away; không có pose là unknown', () => {
  const oneHand = handPoints(landmarks({ x: 160, y: 380 }, null));
  const seam = { x1: 190, y1: 60, x2: 215, y2: 98 };
  assert.equal(handEvidence(seam, oneHand, person), 'unknown');
  assert.equal(handEvidence(seam, null, person), 'unknown');
  assert.equal(handEvidence(seam, [], person), 'unknown');
});

test('tay ở khoảng giữa (không sát, không xa) là unknown', () => {
  const hands = handPoints(landmarks({ x: 160, y: 300 }, { x: 260, y: 300 }));
  const phone = { x1: 270, y1: 220, x2: 290, y2: 250 }; // ~0.13-0.2 person heights from the hands
  assert.equal(handEvidence(phone, hands, person), 'unknown');
});
