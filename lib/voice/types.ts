export type CameraAudioCapabilities = {
  camera_id: string;
  reachable: boolean;
  authenticated: boolean;
  audio_input_supported: boolean;
  codec: string | null;
  sample_rate: number | null;
  channel_count: number | null;
  rtsp_audio_available: boolean;
  talkback_supported: boolean;
  talkback_protocol: string | null;
  speaker_test: 'not_run' | 'success' | 'failed' | 'unsupported';
  probed_at: string;
  probe_note: string;
};

export type VoiceAgentResponse = {
  spoken_response: string;
  display_response: string;
  data?: unknown;
  intent: string;
  camera_action?: {
    intent: import('./voice-camera-action.ts').VoicePtzIntent;
    amount?: import('./voice-camera-action.ts').VoicePtzAmount;
    presetQuery?: string;
  };
};
