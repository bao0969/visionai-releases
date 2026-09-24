import { parseVoicePtzIntent } from './voice-camera-action.ts';

/** Only final utterances may issue a command. A repeated final is ignored briefly. */
export class VoiceCommandGuard {
  private lastKey = '';
  private lastAt = 0;

  accept(cameraId: string, transcript: string, final: boolean, now = Date.now()): boolean {
    if (!final || !transcript.trim()) return false;
    if (parseVoicePtzIntent(transcript).intent === 'camera.stop') return true;
    const key = `${cameraId}:${transcript.normalize('NFC').trim().toLocaleLowerCase('vi')}`;
    if (key === this.lastKey && now - this.lastAt < 2_000) return false;
    this.lastKey = key;
    this.lastAt = now;
    return true;
  }
}
