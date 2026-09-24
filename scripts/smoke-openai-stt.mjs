import { readFile, stat } from 'node:fs/promises';
import { OpenAiSpeechToTextProvider } from '../lib/voice/stt.ts';
import { MAX_VOICE_AUDIO_BYTES, validPcm16Wav } from '../lib/voice/wav.ts';

// Explicitly opt in: this script makes a billable request using a private WAV
// fixture. CI and ordinary test commands never run it.
if (process.env.VISIONAI_LIVE_STT_SMOKE !== '1') {
  console.error('Live STT smoke is disabled. Set VISIONAI_LIVE_STT_SMOKE=1 explicitly.');
  process.exit(2);
}
if (!process.env.OPENAI_API_KEY) {
  console.error('OPENAI_API_KEY is not configured in this process.');
  process.exit(2);
}
if (!process.env.VOICE_STT_SMOKE_WAV) {
  console.error('Set VOICE_STT_SMOKE_WAV to a short private PCM16 mono WAV recording.');
  process.exit(2);
}

try {
  const info = await stat(process.env.VOICE_STT_SMOKE_WAV);
  if (!info.isFile() || info.size > MAX_VOICE_AUDIO_BYTES) throw new Error('Invalid fixture');
  const wav = new Uint8Array(await readFile(process.env.VOICE_STT_SMOKE_WAV));
  if (!validPcm16Wav(wav)) throw new Error('Invalid fixture');
  const header = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const durationSeconds = header.getUint32(40, true) / (header.getUint32(24, true) * 2);
  if (durationSeconds < 0.25 || durationSeconds > 15) throw new Error('Invalid fixture');
  const language = process.env.VOICE_STT_LANGUAGE || 'vi';
  const provider = new OpenAiSpeechToTextProvider();
  const result = await provider.transcribe(wav, { mimeType: 'audio/wav', language });
  if (!result.text) throw new Error('Empty transcript');
  console.log(`LIVE OPENAI STT VERIFIED: non-empty transcript (${result.text.length} characters).`);
} catch {
  // Do not print the key, request, raw audio, private fixture path or upstream body.
  console.error('LIVE OPENAI STT NOT VERIFIED: fixture or transcription request failed.');
  process.exitCode = 1;
}
