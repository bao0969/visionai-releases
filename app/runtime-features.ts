export type RuntimeFeatures = Readonly<{
  activeLearning: boolean;
  modelLab: boolean;
  videoSearch: boolean;
  voiceAi: boolean;
  wifiSensing: boolean;
  poseShadow: boolean;
}>;

type RuntimeFeatureEnvironment = Readonly<{
  activeLearning?: string;
  modelLab?: string;
  videoSearch?: string;
  voiceAi?: string;
  wifiSensing?: string;
  poseShadow?: string;
}>;

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? '');
}

/**
 * Optional modules are fail-closed. They add databases, device APIs or network
 * calls but are not needed for the live camera/inference path, so a missing or
 * misspelled deployment flag keeps them out of the dashboard entirely.
 */
export function runtimeFeaturesFromEnvironment(environment: RuntimeFeatureEnvironment): RuntimeFeatures {
  return Object.freeze({
    activeLearning: enabled(environment.activeLearning),
    modelLab: enabled(environment.modelLab),
    videoSearch: enabled(environment.videoSearch),
    voiceAi: enabled(environment.voiceAi),
    wifiSensing: enabled(environment.wifiSensing),
    poseShadow: enabled(environment.poseShadow),
  });
}

export const RUNTIME_FEATURES = runtimeFeaturesFromEnvironment({
  activeLearning: process.env.NEXT_PUBLIC_VISIONAI_ACTIVE_LEARNING,
  modelLab: process.env.NEXT_PUBLIC_VISIONAI_MODEL_LAB,
  videoSearch: process.env.NEXT_PUBLIC_VISIONAI_VIDEO_SEARCH,
  voiceAi: process.env.NEXT_PUBLIC_VISIONAI_VOICE_AI,
  wifiSensing: process.env.NEXT_PUBLIC_VISIONAI_WIFI_SENSING,
  poseShadow: process.env.NEXT_PUBLIC_VISIONAI_POSE_SHADOW,
});

export const DISABLED_RUNTIME_FEATURE_LABELS = Object.freeze([
  ['activeLearning', 'Active Learning'],
  ['modelLab', 'Model Lab'],
  ['videoSearch', 'Video Search'],
  ['voiceAi', 'Voice/PTZ'],
  ['wifiSensing', 'Wi-Fi Sensing'],
  ['poseShadow', 'Pose shadow'],
] as const)
  .filter(([key]) => !RUNTIME_FEATURES[key])
  .map(([, label]) => label);
