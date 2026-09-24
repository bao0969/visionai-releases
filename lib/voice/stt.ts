export type Transcription = { text: string; confidence?: number };

// The file transcription API uses a plural language hint only for gpt-transcribe.
// Keep supported models explicit so a newly configured model cannot silently
// inherit the wrong multipart schema.
const LANGUAGE_FIELD_BY_MODEL = {
  'gpt-transcribe': 'languages[]',
  'whisper-1': 'language',
  'gpt-4o-transcribe': 'language',
  'gpt-4o-mini-transcribe': 'language',
  'gpt-4o-mini-transcribe-2025-12-15': 'language',
} as const;
type SupportedModel = keyof typeof LANGUAGE_FIELD_BY_MODEL;

export function isVoiceLanguageHint(value: string): boolean {
  return /^[a-z]{2}$/.test(value) || /^zh-(cn|tw|hk)$/.test(value);
}

function languageFieldForModel(model: string): 'languages[]' | 'language' {
  if (!Object.hasOwn(LANGUAGE_FIELD_BY_MODEL, model)) throw new Error('VOICE_STT_MODEL không được hỗ trợ bởi transcription provider.');
  return LANGUAGE_FIELD_BY_MODEL[model as SupportedModel];
}

export interface SpeechToTextProvider {
  transcribe(audio: Uint8Array, opts?: { language?: string; mimeType?: string }): Promise<Transcription>;
}

/** Hermetic fallback. Test/demo fixtures are UTF-8 text bytes, not microphone audio. */
export class MockSpeechToTextProvider implements SpeechToTextProvider {
  async transcribe(audio: Uint8Array): Promise<Transcription> {
    return { text: new TextDecoder().decode(audio).trim(), confidence: 1 };
  }
}

export class OpenAiSpeechToTextProvider implements SpeechToTextProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly transport: typeof fetch;
  constructor(
    apiKey: string = process.env.OPENAI_API_KEY || '',
    model: string = process.env.VOICE_STT_MODEL || 'gpt-transcribe',
    transport: typeof fetch = fetch,
  ) {
    if (!apiKey) throw new Error('OPENAI_API_KEY chưa được cấu hình trên server.');
    languageFieldForModel(model);
    this.apiKey = apiKey;
    this.model = model;
    this.transport = transport;
  }

  async transcribe(audio: Uint8Array, opts: { language?: string; mimeType?: string } = {}): Promise<Transcription> {
    const mimeType = opts.mimeType || 'audio/wav';
    const ext = mimeType === 'audio/wav' ? 'wav' : mimeType === 'audio/webm' ? 'webm' : null;
    if (!ext) throw new Error('Định dạng âm thanh chưa được hỗ trợ.');
    if (audio.byteLength < 512 || audio.byteLength > 5 * 1024 * 1024) throw new Error('Kích thước âm thanh không hợp lệ.');
    const body = new FormData();
    body.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `utterance.${ext}`);
    body.set('model', this.model);
    if (opts.language !== undefined) {
      const field = languageFieldForModel(this.model);
      if (!isVoiceLanguageHint(opts.language) || (field === 'language' && !/^[a-z]{2}$/.test(opts.language))) {
        throw new Error('Mã ngôn ngữ STT không hợp lệ cho model đã chọn.');
      }
      body.set(field, opts.language);
    }
    let response: Response;
    try {
      response = await this.transport('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body, signal: AbortSignal.timeout(20_000),
      });
    } catch { throw new Error('Dịch vụ nhận dạng giọng nói không phản hồi.'); }
    if (!response.ok) throw new Error(`Dịch vụ nhận dạng giọng nói trả lỗi HTTP ${response.status}.`);
    let result: unknown;
    try { result = await response.json(); } catch { throw new Error('Phản hồi STT không hợp lệ.'); }
    const transcript = result && typeof result === 'object' && 'text' in result ? (result as { text: unknown }).text : null;
    if (typeof transcript !== 'string') throw new Error('Dịch vụ STT không trả transcript.');
    const text = transcript.trim().slice(0, 500);
    if (!text) throw new Error('Dịch vụ STT trả transcript rỗng.');
    return { text };
  }
}

export function createSpeechToTextProvider(name = process.env.VOICE_STT_PROVIDER || 'openai'): SpeechToTextProvider {
  if (name === 'openai') return new OpenAiSpeechToTextProvider();
  if (name === 'mock' && process.env.NODE_ENV !== 'production') return new MockSpeechToTextProvider();
  throw new Error(`STT provider "${name}" chưa được cấu hình trong môi trường này.`);
}
