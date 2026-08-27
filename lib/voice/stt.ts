export type Transcription = { text: string; confidence?: number };

export interface SpeechToTextProvider {
  transcribe(audio: Uint8Array, opts?: { language?: string }): Promise<Transcription>;
}

/** Hermetic fallback. Test/demo fixtures are UTF-8 text bytes, not microphone audio. */
export class MockSpeechToTextProvider implements SpeechToTextProvider {
  async transcribe(audio: Uint8Array): Promise<Transcription> {
    return { text: new TextDecoder().decode(audio).trim(), confidence: 1 };
  }
}

export function createSpeechToTextProvider(name = process.env.VOICE_STT_PROVIDER || 'mock'): SpeechToTextProvider {
  if (name === 'mock') return new MockSpeechToTextProvider();
  throw new Error(`STT provider "${name}" chưa được cấu hình trong môi trường này.`);
}
