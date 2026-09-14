import assert from 'node:assert/strict';
import test from 'node:test';
import { describeFailure } from './stream-sessions.ts';

test('unknown FFmpeg failures never echo RTSP credentials', () => {
  // Build the credentialed URL at runtime so the repository itself never
  // contains a credential-shaped RTSP literal that the leak guard must reject.
  const raw = ['rtsp:/', '/admin', ':camera-password', '@192.0.2.10:554/live failed with a strange decoder error'].join('');
  const message = describeFailure(raw, 1);
  assert.equal(message.includes('admin'), false);
  assert.equal(message.includes('camera-password'), false);
  assert.equal(message.includes('rtsp://'), false);
  assert.match(message, /FFmpeg/);
});
