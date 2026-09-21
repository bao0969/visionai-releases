import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { closeRuntimeTelemetryForTests } from '../../../lib/diagnostics/telemetry.ts';
import { POST } from './route.ts';

const SESSION_SECRET = 'runtime-telemetry-route-test-secret-value';

function body() {
  return JSON.stringify({
    version: 1,
    clientId: 'route_client_1234',
    source: 'browser',
    observedAt: Date.now(),
    metrics: {
      cameraSource: 'webcam', cameraState: 'stopped', lastFrameAt: null,
      fps: 0, inferenceFps: 0, inferenceLatency: null, detectorBackend: 'unknown',
      modelLoadStatus: 'idle', modelLoadDurationMs: null, droppedFrames: 0,
      reconnectCount: 0, rtspFailures: 0, ffmpegFailures: 0,
      alertPipelineLatency: null, telegramDeliveryFailures: 0, appVersion: null,
    },
  });
}

function request(payload: string, token?: string, origin = 'http://localhost') {
  const headers = new Headers({
    host: 'localhost', origin, 'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  });
  if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`);
  return new NextRequest('http://localhost/api/telemetry', { method: 'POST', headers, body: payload });
}

test('telemetry route requires same-origin authentication', async () => {
  const previous = process.env.VISIONAI_SESSION_SECRET;
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  try {
    const token = await createSessionToken();
    assert.equal((await POST(request(body()))).status, 401);
    assert.equal((await POST(request(body(), token, 'https://attacker.example'))).status, 403);
  } finally {
    if (previous === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = previous;
  }
});

test('telemetry route accepts one snapshot then rate-limits the same client', async () => {
  const previous = {
    secret: process.env.VISIONAI_SESSION_SECRET,
    filename: process.env.VISIONAI_TELEMETRY_DB,
    vercel: process.env.VERCEL,
  };
  process.env.VISIONAI_SESSION_SECRET = SESSION_SECRET;
  process.env.VISIONAI_TELEMETRY_DB = ':memory:';
  delete process.env.VERCEL;
  closeRuntimeTelemetryForTests();
  try {
    const token = await createSessionToken();
    const accepted = await POST(request(body(), token));
    assert.equal(accepted.status, 202);
    assert.deepEqual(await accepted.json(), { accepted: true });
    const limited = await POST(request(body(), token));
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { accepted: false, reason: 'rate_limited' });
  } finally {
    closeRuntimeTelemetryForTests();
    if (previous.secret === undefined) delete process.env.VISIONAI_SESSION_SECRET;
    else process.env.VISIONAI_SESSION_SECRET = previous.secret;
    if (previous.filename === undefined) delete process.env.VISIONAI_TELEMETRY_DB;
    else process.env.VISIONAI_TELEMETRY_DB = previous.filename;
    if (previous.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous.vercel;
  }
});
