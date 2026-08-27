export function isVoiceAiEnabled() {
  return /^(1|true|yes)$/i.test(process.env.VOICE_AI_ENABLED || 'false');
}

export function isVoicePtzEnabled() {
  return /^(1|true|yes)$/i.test(process.env.VOICE_PTZ_ENABLED || 'false');
}
