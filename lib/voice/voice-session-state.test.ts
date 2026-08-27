import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceSessionStateMachine } from './voice-session-state.ts';

test('guards valid half-duplex transitions', () => {
  const machine = new VoiceSessionStateMachine();
  machine.transition('LISTENING'); machine.transition('RECORDING'); machine.transition('TRANSCRIBING');
  machine.transition('THINKING'); machine.transition('SPEAKING');
  assert.equal(machine.acceptIncomingTranscript(), false);
  assert.throws(() => machine.transition('THINKING'), /không hợp lệ/);
  machine.transition('LISTENING');
  assert.equal(machine.acceptIncomingTranscript(), true);
});
