import assert from 'node:assert/strict';
import test from 'node:test';
import { ImouCloudAudioAdapter, UnsupportedTalkbackError } from './camera-audio-adapter.ts';

test('ImouCloudAudioAdapter reports talkback as unsupported honestly instead of pretending Dahua support', async () => {
  const adapter = new ImouCloudAudioAdapter();
  const capabilities = await adapter.getCapabilities('camera-1');
  assert.equal(capabilities.talkback_supported, false);
  assert.match(capabilities.probe_note || '', /Imou Cloud OpenAPI/);
});

test('ImouCloudAudioAdapter.startTalkback rejects with an Imou-specific reason, not a Dahua one', async () => {
  const adapter = new ImouCloudAudioAdapter();
  await assert.rejects(() => adapter.startTalkback(), (error: unknown) => {
    assert.ok(error instanceof UnsupportedTalkbackError);
    assert.match(error.message, /Imou Cloud OpenAPI/);
    assert.doesNotMatch(error.message, /Dahua|H3AE/);
    return true;
  });
});
