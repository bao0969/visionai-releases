import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateActivation } from './activation.ts';

test('accepts configured Vietnamese and English wake phrases', () => {
  assert.deepEqual(evaluateActivation('AI hôm nay có bao nhiêu người?', { mode: 'wake_phrase' }).accepted, true);
  assert.deepEqual(evaluateActivation('Hey Vision tìm xe màu trắng', { mode: 'wake_phrase' }).accepted, true);
  assert.equal(evaluateActivation('ai, quay trái', { mode: 'wake_phrase' }).command, 'quay trái');
});

test('ignores speech without a wake phrase', () => {
  assert.equal(evaluateActivation('Trời hôm nay nóng thật', { mode: 'wake_phrase' }).accepted, false);
});

test('disabled and push-to-talk modes require explicit activation', () => {
  assert.equal(evaluateActivation('AI tìm xe', { mode: 'disabled' }).accepted, false);
  assert.equal(evaluateActivation('tìm xe', { mode: 'push_to_talk' }).accepted, false);
  assert.equal(evaluateActivation('tìm xe', { mode: 'push_to_talk', triggered: true }).accepted, true);
});
