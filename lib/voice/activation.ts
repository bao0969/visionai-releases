export type VoiceActivationMode = 'disabled' | 'wake_phrase' | 'push_to_talk';

export type ActivationResult = { accepted: boolean; command: string; matchedPhrase?: string };

export function foldVietnamese(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

export function evaluateActivation(
  transcript: string,
  options: { mode: VoiceActivationMode; wakePhrases?: string[]; triggered?: boolean },
): ActivationResult {
  const original = transcript.trim();
  if (!original || options.mode === 'disabled') return { accepted: false, command: '' };
  if (options.mode === 'push_to_talk') {
    return { accepted: Boolean(options.triggered), command: options.triggered ? original : '' };
  }
  const folded = foldVietnamese(original);
  const phrases = (options.wakePhrases?.length ? options.wakePhrases : ['ai', 'hey vision', 'vision'])
    .map((phrase) => foldVietnamese(phrase.trim())).filter(Boolean).sort((a, b) => b.length - a.length);
  const matchedPhrase = phrases.find((phrase) => {
    if (!folded.startsWith(phrase)) return false;
    const tail = folded.slice(phrase.length);
    return !tail || /^[\s,.:;!?]/.test(tail);
  });
  if (!matchedPhrase) return { accepted: false, command: '' };
  return { accepted: true, command: original.slice(matchedPhrase.length).replace(/^[\s,.:;!?]+/, '').trim(), matchedPhrase };
}
