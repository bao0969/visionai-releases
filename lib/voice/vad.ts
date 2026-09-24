export const VOICE_SPEECH_START_THRESHOLD = envNumber('VOICE_SPEECH_START_THRESHOLD', 0.025);
export const VOICE_SPEECH_END_TIMEOUT_MS = envNumber('VOICE_SPEECH_END_TIMEOUT_MS', 700);
export const VOICE_MAX_UTTERANCE_SECONDS = envNumber('VOICE_MAX_UTTERANCE_SECONDS', 15);
export const VOICE_MIN_UTTERANCE_SECONDS = envNumber('VOICE_MIN_UTTERANCE_SECONDS', 0.25);

function envNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function analyzePcm16(frame: Uint8Array) {
  const samples = new Int16Array(frame.buffer, frame.byteOffset, Math.floor(frame.byteLength / 2));
  if (!samples.length) return { energy: 0, zeroCrossingRate: 0 };
  let squares = 0;
  let crossings = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const normalized = samples[index] / 32768;
    squares += normalized * normalized;
    if (index > 0 && (samples[index] >= 0) !== (samples[index - 1] >= 0)) crossings += 1;
  }
  return { energy: Math.sqrt(squares / samples.length), zeroCrossingRate: crossings / samples.length };
}

export type VadEvent = { type: 'speech_start' | 'speech_end' | 'rejected' | 'max_duration'; audio?: Uint8Array };

export class PcmVoiceActivityDetector {
  private speaking = false;
  private chunks: Uint8Array[] = [];
  private speechMs = 0;
  private silenceMs = 0;

  private readonly config: {
    speechStartThreshold: number; speechEndTimeoutMs: number; maxUtteranceSeconds: number; minUtteranceSeconds: number;
  };
  constructor(config = {
    speechStartThreshold: VOICE_SPEECH_START_THRESHOLD,
    speechEndTimeoutMs: VOICE_SPEECH_END_TIMEOUT_MS,
    maxUtteranceSeconds: VOICE_MAX_UTTERANCE_SECONDS,
    minUtteranceSeconds: VOICE_MIN_UTTERANCE_SECONDS,
  }) { this.config = config; }

  feed(frame: Uint8Array, sampleRate: number): VadEvent[] {
    const durationMs = frame.byteLength / 2 / sampleRate * 1_000;
    const speech = analyzePcm16(frame).energy >= this.config.speechStartThreshold;
    const events: VadEvent[] = [];
    if (!this.speaking && speech) {
      this.speaking = true;
      events.push({ type: 'speech_start' });
    }
    if (!this.speaking) return events;
    this.chunks.push(frame.slice());
    this.speechMs += durationMs;
    this.silenceMs = speech ? 0 : this.silenceMs + durationMs;
    if (this.speechMs >= this.config.maxUtteranceSeconds * 1_000) events.push(this.finish('max_duration'));
    else if (this.silenceMs >= this.config.speechEndTimeoutMs) events.push(this.finish('speech_end'));
    return events;
  }

  flush(): VadEvent | null {
    return this.speaking ? this.finish('speech_end') : null;
  }

  private finish(reason: 'speech_end' | 'max_duration'): VadEvent {
    const audio = concat(this.chunks);
    const accepted = this.speechMs - this.silenceMs >= this.config.minUtteranceSeconds * 1_000;
    this.speaking = false; this.chunks = []; this.speechMs = 0; this.silenceMs = 0;
    return accepted ? { type: reason, audio } : { type: 'rejected' };
  }
}

function concat(chunks: Uint8Array[]) {
  const output = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}
