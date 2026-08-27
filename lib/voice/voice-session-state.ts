export type VoiceSessionState = 'IDLE' | 'LISTENING' | 'RECORDING' | 'TRANSCRIBING' | 'THINKING' | 'EXECUTING_ACTION' | 'MOVING_CAMERA' | 'SPEAKING' | 'ERROR';

const transitions: Record<VoiceSessionState, VoiceSessionState[]> = {
  IDLE: ['LISTENING', 'ERROR'], LISTENING: ['RECORDING', 'IDLE', 'ERROR'],
  RECORDING: ['TRANSCRIBING', 'LISTENING', 'ERROR'], TRANSCRIBING: ['THINKING', 'LISTENING', 'ERROR'],
  THINKING: ['SPEAKING', 'EXECUTING_ACTION', 'LISTENING', 'ERROR'], EXECUTING_ACTION: ['MOVING_CAMERA', 'SPEAKING', 'ERROR'],
  MOVING_CAMERA: ['SPEAKING', 'LISTENING', 'ERROR'], SPEAKING: ['LISTENING', 'IDLE', 'ERROR'], ERROR: ['IDLE'],
};

export class VoiceSessionStateMachine {
  state: VoiceSessionState = 'IDLE';
  transition(next: VoiceSessionState) {
    if (!transitions[this.state].includes(next)) throw new Error(`Chuyển trạng thái không hợp lệ: ${this.state} -> ${next}`);
    this.state = next;
  }
  acceptIncomingTranscript() { return this.state !== 'SPEAKING'; }
}
