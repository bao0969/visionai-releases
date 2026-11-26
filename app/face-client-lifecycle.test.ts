import assert from 'node:assert/strict';
import test from 'node:test';
import { FaceIdentityClient } from './face-client.ts';
import type { FaceWorkerRequest, FaceWorkerResponse } from './face-protocol.ts';

class TestWorker extends EventTarget {
  static latest: TestWorker;
  readonly requests: FaceWorkerRequest[] = [];
  constructor() { super(); TestWorker.latest = this; }
  postMessage(request: FaceWorkerRequest) { this.requests.push(request); }
  terminate() {}
  reply(data: FaceWorkerResponse) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

function useTestWorker(t: import('node:test').TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: TestWorker, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
}

test('a delayed worker result and bitmap cannot name a reused track after a reset', (t) => {
  useTestWorker(t);
  let now = 1_000;
  const client = new FaceIdentityClient(() => 1, () => now);
  t.after(() => client.stop());
  const face = new Float32Array(128);
  face[0] = 1;
  client.setPeople([{ id: 'old', name: 'Old person', embeddings: [face] }]);
  client.start();
  const worker = TestWorker.latest;
  worker.reply({ type: 'ready', modelBytes: 1 });
  const area = { x: 0, y: 0, width: 100, height: 100 };
  const targets = [{ trackId: 1, head: area, body: area, skeleton: null }];
  const position = { x1: 0, y1: 0, x2: 100, y2: 100 };
  client.identity.observePosition(1, position, now);
  client.offer({ close() {} } as ImageBitmap, now, targets, client.trackingEpoch);
  const oldEpoch = client.trackingEpoch;
  client.resetTracks();

  worker.reply({ type: 'result', generation: 1, trackingEpoch: oldEpoch,
    captureTime: now, latencyMs: 100, tracks: [{ trackId: 1, embedding: face, faceScore: 1, upper: null, lower: null }] });
  now += 1_000;
  const close = t.mock.fn();
  client.offer({ close } as unknown as ImageBitmap, now, targets, oldEpoch);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(worker.requests.filter((request) => request.type === 'frame').length, 1);

  client.identity.observePosition(1, position, now);
  client.offer({ close() {} } as ImageBitmap, now, targets, client.trackingEpoch);
  worker.reply({ type: 'result', generation: 1, trackingEpoch: client.trackingEpoch,
    captureTime: now, latencyMs: 100, tracks: [{ trackId: 1, embedding: face, faceScore: 1, upper: null, lower: null }] });
  assert.equal(client.identity.identityOf(1), null, 'the delayed match did not count toward two matches');
  now += 1_000;
  client.offer({ close() {} } as ImageBitmap, now, targets, client.trackingEpoch);
  worker.reply({ type: 'result', generation: 1, trackingEpoch: client.trackingEpoch,
    captureTime: now, latencyMs: 100, tracks: [{ trackId: 1, embedding: face, faceScore: 1, upper: null, lower: null }] });
  assert.equal(client.identity.identityOf(1)?.kind, 'known', 'two fresh matches do still assign a name');
});

test('one ambiguous crop blocks a neighbouring vote before any names from that scan are assigned', (t) => {
  useTestWorker(t);
  let now = 1_000;
  const client = new FaceIdentityClient(() => 1, () => now);
  t.after(() => client.stop());
  const face = new Float32Array(128);
  face[0] = 1;
  client.setPeople([{ id: 'alice', name: 'Alice', embeddings: [face] }]);
  client.start();
  const worker = TestWorker.latest;
  worker.reply({ type: 'ready', modelBytes: 1 });
  const areas = [{ x: 0, y: 0, width: 100, height: 200 }, { x: 50, y: 0, width: 100, height: 200 }];
  const targets = areas.map((area, index) => ({ trackId: index + 1, head: area, body: area, skeleton: null }));
  for (const { trackId, body } of targets) {
    client.identity.observePosition(trackId, { x1: body.x, y1: 0, x2: body.x + body.width, y2: body.height }, 0);
  }
  const reply = (includeAmbiguous: boolean) => {
    client.offer({ close() {} } as ImageBitmap, now, targets, client.trackingEpoch);
    const result = { trackId: 2, embedding: face, faceScore: 1, upper: null, lower: null };
    worker.reply({ type: 'result', generation: 1, trackingEpoch: client.trackingEpoch, captureTime: now, latencyMs: 100,
      tracks: includeAmbiguous
        ? [result, { ...result, trackId: 1, faceScore: null, embedding: null, ambiguous: true }]
        : [result] });
    now += 1_000;
  };
  reply(false);
  reply(true);
  reply(false);
  assert.equal(client.identity.identityOf(2), null, 'the uncertain result did not contribute a vote');
  reply(false);
  assert.equal(client.identity.identityOf(2)?.kind, 'known');
});

test('a worker crash while loading releases an enrolment waiting for the model', async (t) => {
  useTestWorker(t);
  const client = new FaceIdentityClient(() => 1, () => 1_000);
  t.after(() => client.stop());
  const close = t.mock.fn();
  const result = client.enroll({ close } as unknown as ImageBitmap);
  TestWorker.latest.dispatchEvent(new Event('error'));
  assert.deepEqual(await result, { embedding: null, reason: 'Worker khuôn mặt lỗi.' });
  assert.equal(close.mock.callCount(), 1);
  assert.equal(client.state, 'failed');
});
