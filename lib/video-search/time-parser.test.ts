import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVietnameseTimeExpression } from './time-parser.ts';

const now = new Date('2026-08-27T08:30:00.000Z'); // 15:30 in Bangkok.

test('parses Bangkok calendar periods', () => {
  assert.deepEqual(parseVietnameseTimeExpression('Tìm xe hôm nay', now), {
    startTime: '2026-08-26T17:00:00.000Z', endTime: '2026-08-27T16:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('Có xe tối qua không?', now), {
    startTime: '2026-08-26T11:00:00.000Z', endTime: '2026-08-26T16:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('sáng nay', now), {
    startTime: '2026-08-26T17:00:00.000Z', endTime: '2026-08-27T04:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('hôm qua', now), {
    startTime: '2026-08-25T17:00:00.000Z', endTime: '2026-08-26T16:59:59.999Z',
  });
});

test('parses explicit and relative time expressions', () => {
  assert.deepEqual(parseVietnameseTimeExpression('từ 14h đến 16h', now), {
    startTime: '2026-08-27T07:00:00.000Z', endTime: '2026-08-27T09:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('từ 14 giờ đến 16 giờ', now), {
    startTime: '2026-08-27T07:00:00.000Z', endTime: '2026-08-27T09:59:59.999Z',
  });
  assert.equal(parseVietnameseTimeExpression('sau 22h', now)?.startTime, '2026-08-27T15:00:00.000Z');
  assert.equal(parseVietnameseTimeExpression('trước 7h', now)?.endTime, '2026-08-27T00:00:00.000Z');
  assert.deepEqual(parseVietnameseTimeExpression('30 phút trước', now), {
    startTime: '2026-08-27T08:00:00.000Z', endTime: now.toISOString(),
  });
  assert.deepEqual(parseVietnameseTimeExpression('khoảng 2 giờ sáng', now), {
    startTime: '2026-08-26T19:00:00.000Z', endTime: '2026-08-26T19:59:59.999Z',
  });
  assert.equal(parseVietnameseTimeExpression('không có thời gian', now), null);
});

test('parses named periods and conservative bare hour expressions', () => {
  assert.deepEqual(parseVietnameseTimeExpression('trưa nay', now), {
    startTime: '2026-08-27T04:00:00.000Z', endTime: '2026-08-27T06:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('chiều nay', now), {
    startTime: '2026-08-27T05:00:00.000Z', endTime: '2026-08-27T10:59:59.999Z',
  });
  assert.deepEqual(parseVietnameseTimeExpression('tối nay', now), {
    startTime: '2026-08-27T11:00:00.000Z', endTime: '2026-08-27T16:59:59.999Z',
  });
  assert.equal(parseVietnameseTimeExpression('8 giờ sáng', now)?.startTime, '2026-08-27T01:00:00.000Z');
  assert.equal(parseVietnameseTimeExpression('8 giờ tối', now)?.startTime, '2026-08-27T13:00:00.000Z');
  assert.equal(parseVietnameseTimeExpression('20 giờ', now)?.startTime, '2026-08-27T13:00:00.000Z');
  assert.deepEqual(parseVietnameseTimeExpression('từ 8 giờ đến 9 giờ', now), {
    startTime: '2026-08-27T01:00:00.000Z', endTime: '2026-08-27T02:59:59.999Z',
  });
  assert.equal(parseVietnameseTimeExpression('3 người', now), null);
});

test('handles edge hours without rolling into unintended days', () => {
  assert.equal(parseVietnameseTimeExpression('từ 0 đến 24', now)?.startTime, '2026-08-26T17:00:00.000Z');
  assert.equal(parseVietnameseTimeExpression('từ 0 đến 24', now)?.endTime, '2026-08-27T16:59:59.999Z');
  assert.equal(parseVietnameseTimeExpression('từ 24 đến 24', now), null);
  assert.equal(parseVietnameseTimeExpression('từ 16 đến 14', now), null);
});
