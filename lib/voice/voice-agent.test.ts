import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeVideoEventStoreForTests, insertVideoEvent } from '../video-search/event-store.ts';
import { VoiceAgentService } from './voice-agent.ts';
import { VoiceSessionStore } from './voice-session.ts';
import { closeVoiceStoreForTests } from './voice-store.ts';

async function withStore(run: (agent: VoiceAgentService) => Promise<void>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'visionai-voice-agent-'));
  process.env.VISIONAI_VIDEO_EVENTS_DB = path.join(directory, 'events.db');
  await closeVideoEventStoreForTests(); closeVoiceStoreForTests();
  const sessions = new VoiceSessionStore(60_000, () => Date.now(), () => {});
  const agent = new VoiceAgentService(sessions);
  await insertVideoEvent({ id: 'person-now', cameraId: 'camera-1', cameraName: 'Camera 1', objectType: 'person', label: 'Người tại cổng',
    attributes: {}, zone: 'Cổng', confidence: 0.9, occurredAt: new Date().toISOString(), snapshot: null });
  return run(agent).finally(async () => {
    await closeVideoEventStoreForTests(); closeVoiceStoreForTests(); delete process.env.VISIONAI_VIDEO_EVENTS_DB;
    fs.rmSync(directory, { recursive: true, force: true });
  });
}

test('handles a live detection count through the real event store', () => withStore(async (agent) => {
  const response = await agent.handle('hiện tại có bao nhiêu người', { cameraId: 'camera-1', sessionId: 'count-session' });
  assert.equal(response.intent, 'get_detection_count');
  assert.match(response.spoken_response, /1/);
}));

test('a count answer carries no snapshots; a search answer still does', () => withStore(async (agent) => {
  const snapshot = `data:image/jpeg;base64,${'A'.repeat(2_000)}`;
  await insertVideoEvent({ id: 'person-imaged', cameraId: 'camera-1', cameraName: 'Camera 1', objectType: 'person', label: 'Người tại cổng',
    attributes: {}, zone: 'Cổng', confidence: 0.95, occurredAt: new Date().toISOString(), snapshot, source: 'test', sourceEventId: 'imaged' });
  const counted = await agent.handle('hiện tại có bao nhiêu người', { cameraId: 'camera-1', sessionId: 'count-images' });
  assert.equal(counted.intent, 'get_detection_count');
  assert.match(counted.spoken_response, /2/);
  assert.doesNotMatch(JSON.stringify(counted), /base64/);
  const searched = await agent.handle('tìm người ở cổng', { cameraId: 'camera-1', sessionId: 'search-images' });
  assert.equal(searched.intent, 'search_video');
  const results = (searched.data as { results: Array<{ id: string; snapshot: string | null }> }).results;
  assert.equal(results.find((item) => item.id === 'person-imaged')?.snapshot, snapshot);
}));

test('handles a historical search through search_video', () => withStore(async (agent) => {
  const response = await agent.handle('tìm người ở cổng', { cameraId: 'camera-1', sessionId: 'search-session' });
  assert.equal(response.intent, 'search_video');
  assert.match(response.spoken_response, /1/);
}));

test('reports camera status from latest real event without fake uptime', () => withStore(async (agent) => {
  const response = await agent.handle('trạng thái camera sao', { cameraId: 'camera-1' });
  assert.equal(response.intent, 'get_camera_status');
  assert.match(response.display_response, /không phải telemetry uptime/);
}));

test('answers a simple latest-result follow-up', () => withStore(async (agent) => {
  const first = await agent.handle('tìm người ở cổng', { cameraId: 'camera-1', sessionId: 'follow-session' });
  assert.equal(first.intent, 'search_video');
  const follow = await agent.handle('Lần gần nhất lúc mấy giờ?', { cameraId: 'camera-1', sessionId: 'follow-session' });
  assert.equal(follow.intent, 'follow_up_latest');
  assert.match(follow.spoken_response, /Lần gần nhất/);
}));

test('recognizes a historical query with an unlisted keyword ("ai", "tối qua") as search, not unrecognized', () => withStore(async (agent) => {
  const response = await agent.handle('tối qua có ai vào cổng không', { cameraId: 'camera-1', sessionId: 'ai-toi-qua-session' });
  assert.equal(response.intent, 'search_video');
}));

test('returns a safe response for an unrecognized request', () => withStore(async (agent) => {
  const response = await agent.handle('mở nhạc giúp tôi', { cameraId: 'camera-1' });
  assert.equal(response.intent, 'unrecognized');
  assert.match(response.spoken_response, /chỉ đọc/);
}));
