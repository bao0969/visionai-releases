import assert from 'node:assert/strict';
import test from 'node:test';
import { holdScreenAwake, type WakeLockSentinelLike } from './screen-wake-lock.ts';

function fakeDocument(state: DocumentVisibilityState = 'visible') {
  const listeners = new Set<() => void>();
  return {
    visibilityState: state,
    addEventListener: (_type: 'visibilitychange', listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_type: 'visibilitychange', listener: () => void) => { listeners.delete(listener); },
    show(next: DocumentVisibilityState) {
      this.visibilityState = next;
      for (const listener of [...listeners]) listener();
    },
    listeners,
  };
}

function fakeWakeLock() {
  const granted: Array<WakeLockSentinelLike & { released: boolean }> = [];
  return {
    granted,
    requests: 0,
    async request() {
      this.requests += 1;
      const sentinel = { released: false, async release() { sentinel.released = true; } };
      granted.push(sentinel);
      return sentinel;
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a visible page asks for the lock once and gives it back on release', async () => {
  const doc = fakeDocument();
  const wakeLock = fakeWakeLock();
  const release = holdScreenAwake(doc, wakeLock);
  await settle();
  assert.equal(wakeLock.requests, 1);
  doc.show('visible');
  await settle();
  assert.equal(wakeLock.requests, 1, 'a held lock is not requested twice');
  release();
  assert.equal(wakeLock.granted[0].released, true);
  assert.equal(doc.listeners.size, 0);
});

test('the lock the browser dropped while hidden is taken again on return', async () => {
  const doc = fakeDocument();
  const wakeLock = fakeWakeLock();
  const release = holdScreenAwake(doc, wakeLock);
  await settle();
  wakeLock.granted[0].released = true;
  doc.show('hidden');
  await settle();
  assert.equal(wakeLock.requests, 1, 'a hidden page cannot hold the screen');
  doc.show('visible');
  await settle();
  assert.equal(wakeLock.requests, 2);
  release();
});

test('a lock granted after release is handed straight back', async () => {
  const doc = fakeDocument();
  const wakeLock = fakeWakeLock();
  const release = holdScreenAwake(doc, wakeLock);
  release();
  await settle();
  assert.equal(wakeLock.granted[0].released, true);
});

test('no API or a refusal leaves monitoring unaffected', async () => {
  const doc = fakeDocument();
  holdScreenAwake(doc, undefined)();
  const release = holdScreenAwake(doc, { request: () => Promise.reject(new DOMException('low power', 'NotAllowedError')) });
  await settle();
  release();
});
