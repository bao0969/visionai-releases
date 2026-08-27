import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceSessionStore } from './voice-session.ts';

test('resolves a recent follow-up from session context', () => {
  const store = new VoiceSessionStore(1_000, () => Date.now(), () => {});
  const session = store.getOrCreate('session-1', 'camera-1');
  store.update(session, { lastQuery: 'tìm người ở cổng' });
  assert.equal(store.resolveFollowUp(session, 'Lần gần nhất lúc mấy giờ?'), 'tìm người ở cổng');
});

test('expires a session after inactivity', () => {
  let now = 1_000;
  const store = new VoiceSessionStore(100, () => now, () => {});
  store.getOrCreate('session-1', 'camera-1');
  now = 1_101;
  assert.equal(store.get('session-1'), undefined);
});
