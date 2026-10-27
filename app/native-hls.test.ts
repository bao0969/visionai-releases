import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeHlsPlayer } from './native-hls.ts';

test('native HLS refreshes its ticket after every loaded source and ignores an old run', async () => {
  class Video extends EventTarget {
    src = ''; plays = 0; loads = 0;
    buffered = { length: 1, end: () => 30 };
    play() { this.plays++; return Promise.resolve(); }
    load() { this.loads++; }
  }
  const video = new Video();
  let current = true;
  let refreshes = 0;
  let recoveries = 0;
  let flowing = 0;
  const player = createNativeHlsPlayer(video as unknown as HTMLVideoElement, () => current, () => refreshes++, () => recoveries++, () => flowing++);
  player.loadSource('/initial-ticket');
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(refreshes, 1);
  player.loadSource('/renewed-ticket');
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(refreshes, 2, 'renewed playlists arm the next refresh too');
  assert.equal(flowing, 0, 'metadata alone cannot reset the recovery budget');
  video.dispatchEvent(new Event('loadeddata'));
  assert.equal(flowing, 1, 'a decoded frame can reset the recovery budget');
  assert.equal(video.src, '/renewed-ticket');
  assert.equal(player.liveSyncPosition, 28);
  video.dispatchEvent(new Event('error'));
  assert.equal(recoveries, 1);
  current = false;
  video.src = '/new-run';
  player.loadSource('/late-old-ticket');
  video.dispatchEvent(new Event('loadedmetadata'));
  video.dispatchEvent(new Event('error'));
  assert.equal(video.src, '/new-run');
  assert.equal(refreshes, 2);
  assert.equal(recoveries, 1);
  player.destroy();
  current = true;
  video.dispatchEvent(new Event('error'));
  assert.equal(recoveries, 1, 'destroy removes listeners even when a later run is active');
});
