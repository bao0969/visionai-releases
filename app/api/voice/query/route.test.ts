import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { createSessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { closeVideoEventStoreForTests, insertVideoEvent } from '../../../../lib/video-search/event-store.ts';
import { VoiceAgentService } from '../../../../lib/voice/voice-agent.ts';
import { closeVoiceStoreForTests, saveVoiceSettings } from '../../../../lib/voice/voice-store.ts';
import { POST } from './route.ts';

const secret = 'voice-query-route-test-secret-value';

function request(body: unknown, token: string) {
  const headers = new Headers({ host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json',
    cookie: `${SESSION_COOKIE}=${token}` });
  return new NextRequest('http://localhost/api/voice/query', { method: 'POST', headers, body: JSON.stringify(body) });
}

async function withVoice(run: (token: string) => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-query-'));
  const previous = { secret: process.env.VISIONAI_SESSION_SECRET, enabled: process.env.VOICE_AI_ENABLED, db: process.env.VISIONAI_VIDEO_EVENTS_DB };
  process.env.VISIONAI_SESSION_SECRET = secret;
  process.env.VOICE_AI_ENABLED = 'true';
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests(); closeVoiceStoreForTests();
  try {
    await saveVoiceSettings('camera-1', { enabled: true, activation_mode: 'push_to_talk' });
    await run(await createSessionToken());
  } finally {
    await closeVideoEventStoreForTests(); closeVoiceStoreForTests();
    for (const [name, value] of [['VISIONAI_SESSION_SECRET', previous.secret], ['VOICE_AI_ENABLED', previous.enabled],
      ['VISIONAI_VIDEO_EVENTS_DB', previous.db]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('a failed voice query answers generically and logs only a redacted detail', () => withVoice(async (token) => {
  const originalHandle = VoiceAgentService.prototype.handle;
  const originalError = console.error;
  const logged: unknown[][] = [];
  const fixturePassword = 'fixture-sensitive-password';
  const fixtureUrl = new URL('libsql://db.example.invalid');
  fixtureUrl.username = 'fixture-operator';
  fixtureUrl.password = fixturePassword;
  VoiceAgentService.prototype.handle = async () => {
    throw new Error(`connect ${fixtureUrl.href} failed`);
  };
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const response = await POST(request({ camera_id: 'camera-1', transcript: 'tìm người', triggered: true }, token));
    assert.equal(response.status, 500);
    const body = await response.json() as { error: string };
    assert.equal(body.error, 'Voice Agent không xử lý được yêu cầu.');
    assert.doesNotMatch(JSON.stringify(body), /libsql|db\.example/);
    assert.ok(!JSON.stringify(body).includes(fixturePassword));
    const line = JSON.stringify(logged);
    assert.match(line, /db\.example\.invalid/, 'the operator can still see what failed');
    assert.ok(!line.includes(fixturePassword));
  } finally {
    VoiceAgentService.prototype.handle = originalHandle;
    console.error = originalError;
  }
}));

test('a voice count answer carries no snapshots', () => withVoice(async (token) => {
  await insertVideoEvent({ id: 'imaged', cameraId: 'camera-1', cameraName: 'Camera 1', objectType: 'person', label: 'Người',
    attributes: {}, zone: 'Cổng', confidence: 0.9, occurredAt: new Date().toISOString(),
    snapshot: `data:image/jpeg;base64,${'A'.repeat(2_000)}`, source: 'test', sourceEventId: 'imaged' });
  const response = await POST(request({ camera_id: 'camera-1', transcript: 'hiện tại có bao nhiêu người', triggered: true }, token));
  assert.equal(response.status, 200);
  const body = await response.json() as { intent: string; data: { total_results: number } };
  assert.equal(body.intent, 'get_detection_count');
  assert.equal(body.data.total_results, 1);
  assert.doesNotMatch(JSON.stringify(body), /base64/);
}));
