export type SharedPtzAmount = 'small' | 'medium' | 'large';

export type MobileIntent =
  | 'camera.pan_left' | 'camera.pan_right' | 'camera.tilt_up' | 'camera.tilt_down'
  | 'camera.zoom_in' | 'camera.zoom_out' | 'camera.stop' | 'camera.goto_home';

export function parseMobileVoiceIntent(transcript: string): { intent: MobileIntent; amount?: SharedPtzAmount } | null {
  const words = transcript.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words || words.length > 500) return null;
  const amount: SharedPtzAmount = /\b(mot chut|nhe thoi|them chut nua)\b/.test(words) ? 'small'
    : /\b(nhieu hon|that nhieu|manh hon)\b/.test(words) ? 'large' : 'medium';
  // A stop is a safety action and wins over movement words in the same utterance.
  if (/\b(dung lai|dung camera|dung)\b/.test(words)) return { intent: 'camera.stop' };
  const patterns: Array<[RegExp, MobileIntent]> = [
    [/\b(quay|xoay|lia|nhin)( camera)?( sang)? trai\b/, 'camera.pan_left'],
    [/\b(quay|xoay|lia|nhin)( camera)?( sang)? phai\b/, 'camera.pan_right'],
    [/\b(nhin|quay|huong|ngang)( camera)? len\b/, 'camera.tilt_up'],
    [/\b(nhin|quay|huong|ha)( camera)? xuong\b/, 'camera.tilt_down'],
    [/\b(phong to|zoom in|zoom vao)\b/, 'camera.zoom_in'],
    [/\b(thu nho|zoom out|zoom ra)\b/, 'camera.zoom_out'],
    [/\b(ve vi tri ban dau|ve nha|ve home)\b/, 'camera.goto_home'],
  ];
  const match = patterns.find(([pattern]) => pattern.test(words));
  return match ? match[1] === 'camera.goto_home' ? { intent: match[1] } : { intent: match[1], amount } : null;
}
