import assert from 'node:assert/strict';
import test from 'node:test';
import { openedWebcamIdentity } from './camera-identity.ts';

test('camera evidence uses the opened device, even before permission updates the picker', () => {
  const actual = { getSettings: () => ({ deviceId: 'opened-stand-in' }), label: 'Actual USB camera' };
  assert.deepEqual(openedWebcamIdentity(actual), { cameraId: 'opened-stand-in', cameraName: 'Actual USB camera' });
  assert.deepEqual(openedWebcamIdentity(undefined), { cameraId: 'default', cameraName: 'Camera mặc định' });
});
