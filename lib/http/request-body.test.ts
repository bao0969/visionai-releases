import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyErrorStatus, readJsonBody, readJsonObject, RequestBodyError } from './request-body.ts';

test('the stream byte limit holds even with a false or missing Content-Length', async () => {
  for (const declared of [null, '1']) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) { controller.enqueue(new TextEncoder().encode('x'.repeat(100))); },
      cancel() { cancelled = true; },
    });
    const headers = new Headers(declared === null ? {} : { 'content-length': declared });
    await assert.rejects(readJsonBody({ body, headers }, 8), (error) => bodyErrorStatus(error) === 413);
    assert.equal(cancelled, true);
  }
});

test('limits count UTF-8 bytes and accept an exactly full request', async () => {
  const body = JSON.stringify({ name: 'Đặng' });
  const bytes = new TextEncoder().encode(body).byteLength;
  assert.deepEqual(await readJsonObject(new Request('http://localhost', { method: 'POST', body }), bytes), { name: 'Đặng' });
  await assert.rejects(readJsonObject(new Request('http://localhost', { method: 'POST', body }), bytes - 1),
    (error) => bodyErrorStatus(error) === 413);
});

test('object routes reject null, arrays and primitives before using their fields', async () => {
  for (const body of ['null', '[]', 'false', '42', '"text"', '{broken']) {
    await assert.rejects(readJsonObject(new Request('http://localhost', { method: 'POST', body }), 128),
      (error) => error instanceof RequestBodyError && error.status === 400);
  }
  assert.deepEqual(await readJsonBody(new Request('http://localhost', { method: 'POST', body: '[]' }), 128), []);
});

test('rejects invalid byte encodings and invalid declared lengths', async () => {
  const badUtf8 = new Request('http://localhost', { method: 'POST', body: new Uint8Array([123, 34, 120, 34, 58, 34, 255, 34, 125]) });
  await assert.rejects(readJsonBody(badUtf8, 100), (error) => bodyErrorStatus(error) === 400);
  for (const declared of ['-1', '1.5', 'NaN', '100000000000000000000']) {
    await assert.rejects(readJsonBody({ body: null, headers: new Headers({ 'content-length': declared }) }, 100),
      (error) => bodyErrorStatus(error) === 413);
  }
});
