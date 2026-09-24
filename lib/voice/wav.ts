export const MAX_VOICE_AUDIO_BYTES = 5 * 1024 * 1024;

/** PCM16 mono WAV, matching the browser microphone capture path. */
export function encodePcm16Wav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 96_000 || pcm.length % 2) throw new Error('Thông số PCM không hợp lệ.');
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const ascii = (offset: number, value: string) => { for (let i = 0; i < value.length; i += 1) wav[offset + i] = value.charCodeAt(i); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + pcm.length, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data');
  view.setUint32(40, pcm.length, true); wav.set(pcm, 44);
  return wav;
}

export function validPcm16Wav(audio: Uint8Array): boolean {
  if (audio.length < 512 || audio.length > MAX_VOICE_AUDIO_BYTES) return false;
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  const ascii = (offset: number, value: string) => [...value].every((char, index) => audio[offset + index] === char.charCodeAt(0));
  return ascii(0, 'RIFF') && ascii(8, 'WAVE') && ascii(12, 'fmt ') && ascii(36, 'data')
    && view.getUint32(4, true) === audio.length - 8 && view.getUint32(16, true) === 16
    && view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1
    && view.getUint16(34, true) === 16 && view.getUint16(32, true) === 2
    && view.getUint32(24, true) >= 8_000 && view.getUint32(24, true) <= 96_000
    && view.getUint32(40, true) === audio.length - 44;
}
