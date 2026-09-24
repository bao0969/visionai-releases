import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceCommandGuard } from './command-guard.ts';

test('interim and repeated final utterances cannot repeat movement', () => {
  const guard = new VoiceCommandGuard();
  assert.equal(guard.accept('one', 'AI quay trái', false, 1_000), false);
  assert.equal(guard.accept('one', 'AI quay trái', true, 1_010), true);
  assert.equal(guard.accept('one', 'AI quay trái', true, 1_100), false);
  assert.equal(guard.accept('one', 'AI quay phải', true, 1_200), true);
  assert.equal(guard.accept('one', 'AI quay trái', true, 3_100), true);
});

test('stop remains available during cooldown and camera keys are separate', () => {
  const guard = new VoiceCommandGuard();
  assert.equal(guard.accept('one', 'AI quay trái', true, 1_000), true);
  assert.equal(guard.accept('two', 'AI quay trái', true, 1_100), true);
  assert.equal(guard.accept('one', 'AI dừng lại', true, 1_200), true);
  assert.equal(guard.accept('one', 'AI dừng lại', true, 1_300), true);
});
