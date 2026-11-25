import assert from 'node:assert/strict';
import test from 'node:test';
import { describeWindow } from './messenger-window.ts';

test('the 24 h Messenger window is explained in terms of what the operator must do', () => {
  const now = Date.parse('2026-11-25T10:00:00Z');
  assert.match(describeWindow({ paired: false, windowEndsAt: null, recipientFrom: null }, now), /Chưa có người nhận/);
  assert.match(describeWindow({ paired: true, windowEndsAt: '2026-11-25T15:30:00Z', recipientFrom: 'pairing' }, now), /còn 5 giờ 30 phút/);
  assert.match(describeWindow({ paired: true, windowEndsAt: '2026-11-25T09:00:00Z', recipientFrom: 'pairing' }, now), /đang chặn cảnh báo/);
  assert.match(describeWindow({ paired: true, windowEndsAt: null, recipientFrom: 'env' }, now), /cố định/);
});
