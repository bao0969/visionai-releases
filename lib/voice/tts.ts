export type SynthesizedAudio = { pcm: Uint8Array; sampleRate: number; channels: number };

export interface TextToSpeechProvider {
  synthesize(text: string, opts?: { language?: string; voice?: string }): Promise<SynthesizedAudio>;
}

export class MockTextToSpeechProvider implements TextToSpeechProvider {
  async synthesize(text: string): Promise<SynthesizedAudio> {
    const samples = Math.max(80, text.length * 80);
    return { pcm: new Uint8Array(samples * 2), sampleRate: 8_000, channels: 1 };
  }
}

export function convertPcm16(
  pcm: Uint8Array,
  input: { sampleRate: number; channels: number },
  output: { sampleRate: number; channels: number },
): Uint8Array {
  if (input.sampleRate <= 0 || output.sampleRate <= 0 || ![1, 2].includes(input.channels) || output.channels !== 1) {
    throw new Error('Định dạng PCM không được hỗ trợ.');
  }
  const source = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const sourceFrames = Math.floor(source.length / input.channels);
  const outputFrames = Math.max(0, Math.floor(sourceFrames * output.sampleRate / input.sampleRate));
  const result = new Int16Array(outputFrames);
  for (let index = 0; index < outputFrames; index += 1) {
    const sourceFrame = Math.min(sourceFrames - 1, Math.floor(index * input.sampleRate / output.sampleRate));
    let sample = 0;
    for (let channel = 0; channel < input.channels; channel += 1) sample += source[sourceFrame * input.channels + channel] || 0;
    result[index] = Math.round(sample / input.channels);
  }
  return new Uint8Array(result.buffer);
}
