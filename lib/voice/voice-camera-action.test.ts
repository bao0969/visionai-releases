import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateActivation } from './activation.ts';
import { parseVoicePtzIntent, VoiceCameraActionService, type VoicePtzAdapter } from './voice-camera-action.ts';

test('parses Vietnamese PTZ commands and gives stop highest priority', () => {
  assert.deepEqual(parseVoicePtzIntent('quay trái'), { intent: 'camera.pan_left', amount: 'medium' });
  assert.deepEqual(parseVoicePtzIntent('quay sang phải một chút'), { intent: 'camera.pan_right', amount: 'small' });
  assert.deepEqual(parseVoicePtzIntent('nhìn lên'), { intent: 'camera.tilt_up', amount: 'medium' });
  assert.deepEqual(parseVoicePtzIntent('nhìn xuống'), { intent: 'camera.tilt_down', amount: 'medium' });
  assert.deepEqual(parseVoicePtzIntent('quay trái rồi dừng camera'), { intent: 'camera.stop' });
  assert.deepEqual(parseVoicePtzIntent('AI zoom in nhiều hơn'), { intent: 'camera.zoom_in', amount: 'large' });
  assert.deepEqual(parseVoicePtzIntent('ai ve vi tri ban dau'), { intent: 'camera.goto_home' });
  assert.deepEqual(parseVoicePtzIntent('xoay sang phai mot chut'), { intent: 'camera.pan_right', amount: 'small' });
});

test('PTZ still requires the existing wake phrase activation', () => {
  assert.equal(evaluateActivation('quay trái', { mode: 'wake_phrase', wakePhrases: ['AI'] }).accepted, false);
  const activation = evaluateActivation('AI quay trái', { mode: 'wake_phrase', wakePhrases: ['AI'] });
  assert.equal(activation.accepted, true);
  assert.equal(parseVoicePtzIntent(activation.command).intent, 'camera.pan_left');
});

function adapter(overrides: Partial<VoicePtzAdapter> = {}) {
  const calls: string[] = [];
  const value: VoicePtzAdapter = {
    pan: async (_id, direction) => { calls.push(`pan:${direction}`); return { ok: true }; },
    tilt: async (_id, direction) => { calls.push(`tilt:${direction}`); return { ok: true }; },
    stop: async () => { calls.push('stop'); return { ok: true }; },
    zoom: async (_id, direction) => { calls.push(`zoom:${direction}`); return { ok: true }; },
    presets: async () => [{ id: 'gate', name: 'Cổng chính' }],
    gotoPreset: async (_id, id) => { calls.push(`preset:${id}`); return { ok: true }; },
    gotoHome: async () => { calls.push('home'); return { ok: true }; },
    ...overrides,
  };
  return { value, calls };
}

const capabilities = { ptz: true, pan: true, tilt: true, zoom: true, presets: true, stop: true };
const allowed = { globalEnabled: true, cameraEnabled: true };

test('permission and invalid amounts block the PTZ adapter', async () => {
  const mock = adapter();
  const service = new VoiceCameraActionService(mock.value);
  const denied = await service.execute('camera.pan_left', { amount: 'small' }, { cameraId: 'one', permissions: { ...allowed, cameraEnabled: false }, capabilities });
  assert.equal(denied.ok, false);
  const invalid = await service.execute('camera.pan_left', { amount: 'anything' }, { cameraId: 'one', permissions: allowed, capabilities });
  assert.equal(invalid.ok, false);
  assert.deepEqual(mock.calls, []);
});

test('STOP bypasses movement gates and absent capability as a safety action', async () => {
  const mock = adapter();
  const result = await new VoiceCameraActionService(mock.value).execute('camera.stop', {}, {
    cameraId: 'one', permissions: { globalEnabled: false, cameraEnabled: false }, capabilities: { ...capabilities, ptz: false, stop: false },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(mock.calls, ['stop']);
});

test('missing Electron bridge refuses movement', async () => {
  const result = await new VoiceCameraActionService().execute('camera.pan_left', { amount: 'small' }, {
    cameraId: 'one', permissions: allowed, capabilities,
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /desktop/);
});

test('unsupported zoom does not invoke the PTZ adapter', async () => {
  const mock = adapter();
  const result = await new VoiceCameraActionService(mock.value).execute('camera.zoom_in', { amount: 'small' }, {
    cameraId: 'one', permissions: allowed, capabilities: { ...capabilities, zoom: false },
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /không hỗ trợ zoom/i);
  assert.deepEqual(mock.calls, []);
});

test('preset resolution uses only the real preset list', async () => {
  const mock = adapter();
  const service = new VoiceCameraActionService(mock.value);
  const missing = await service.execute('camera.goto_preset', { presetQuery: 'nhà xe' }, { cameraId: 'one', permissions: allowed, capabilities });
  assert.equal(missing.ok, false);
  assert.deepEqual(mock.calls, []);
  const found = await service.execute('camera.goto_preset', { presetQuery: 'cong chinh' }, { cameraId: 'one', permissions: allowed, capabilities });
  assert.equal(found.ok, true);
  assert.deepEqual(mock.calls, ['preset:gate']);
});
