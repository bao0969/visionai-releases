import { PcmVoiceActivityDetector, type VadEvent } from '../lib/voice/vad.ts';
import { encodePcm16Wav } from '../lib/voice/wav.ts';

type VadConfig = { speechStartThreshold: number; speechEndTimeoutMs: number; maxUtteranceSeconds: number; minUtteranceSeconds: number };
export type MicrophoneState = 'listening' | 'hearing' | 'silence' | 'error';

/** Captures the operator's PC microphone; no camera audio is used for commands. */
export class MicrophoneVoiceCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private detector: PcmVoiceActivityDetector;
  private active = false;
  /** Bumped by every start and stop: a start that awaited permission or audio
   * startup while stop() ran is stale, and must not become the live capture. */
  private attempt = 0;
  private sampleRate = 0;
  private readonly onUtterance: (wav: Uint8Array) => void;
  private readonly onState: (state: MicrophoneState) => void;
  private readonly onError: (message: string) => void;

  constructor(options: { vad: VadConfig; onUtterance: (wav: Uint8Array) => void; onState: (state: MicrophoneState) => void; onError: (message: string) => void }) {
    this.detector = new PcmVoiceActivityDetector(options.vad);
    this.onUtterance = options.onUtterance;
    this.onState = options.onState;
    this.onError = options.onError;
  }

  async start() {
    if (this.active) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Máy tính không hỗ trợ microphone trong ứng dụng này.');
    const attempt = ++this.attempt;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (attempt !== this.attempt) {
        // Cancelled while the permission prompt was open: release what it granted.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const context = new AudioContext();
      this.context = context;
      this.sampleRate = context.sampleRate;
      this.source = context.createMediaStreamSource(stream);
      this.processor = context.createScriptProcessor(2048, 1, 1);
      this.processor.onaudioprocess = (event) => {
        if (!this.active) return;
        const samples = event.inputBuffer.getChannelData(0);
        const frame = new Uint8Array(samples.length * 2);
        const view = new DataView(frame.buffer);
        for (let index = 0; index < samples.length; index += 1) {
          const clipped = Math.max(-1, Math.min(1, samples[index]));
          view.setInt16(index * 2, Math.round(clipped < 0 ? clipped * 32768 : clipped * 32767), true);
        }
        for (const detected of this.detector.feed(frame, this.sampleRate)) this.handle(detected);
      };
      this.source.connect(this.processor);
      this.processor.connect(context.destination);
      stream.getAudioTracks().forEach((track) => {
        const disconnected = () => { if (this.active) { this.onState('error'); this.onError('Microphone đã ngắt kết nối hoặc không có tín hiệu đầu vào.'); void this.stop(false); } };
        track.onended = disconnected;
        track.onmute = disconnected;
      });
      await context.resume();
      if (attempt !== this.attempt) return; // stop() ran meanwhile and released all of it
      this.active = true;
      this.onState('listening');
    } catch (error) {
      if (attempt !== this.attempt) return; // a cancelled start has nothing to report
      await this.stop(false);
      throw error;
    }
  }

  private handle(event: VadEvent) {
    if (event.type === 'speech_start') this.onState('hearing');
    else if (event.type === 'rejected') this.onState('silence');
    else if (event.audio) {
      this.onUtterance(encodePcm16Wav(event.audio, this.sampleRate));
      this.onState('listening');
    }
  }

  async stop(flush: boolean) {
    if (flush) {
      const event = this.detector.flush();
      if (event) this.handle(event);
    }
    this.active = false;
    this.attempt += 1;
    if (this.processor) { this.processor.onaudioprocess = null; this.processor.disconnect(); this.processor = null; }
    this.source?.disconnect(); this.source = null;
    this.stream?.getTracks().forEach((track) => { track.onended = null; track.onmute = null; track.stop(); }); this.stream = null;
    const context = this.context; this.context = null;
    if (context) await context.close().catch(() => {});
  }
}
