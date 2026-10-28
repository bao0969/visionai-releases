export type RuntimeFeatures = Readonly<{
  activeLearning: boolean;
  modelLab: boolean;
  videoSearch: boolean;
  voiceAi: boolean;
  wifiSensing: boolean;
  /** Joint-based posture from the pose worker, preferred over the box heuristic
   * while fresh. On unless explicitly switched off; see lib/ai/posture-fusion.ts. */
  posePosture: boolean;
  /** Fight/fall scoring of pose skeletons, counted and shown, never alerting.
   * Off unless switched on; needs posePosture, because it reads that worker's
   * skeletons and asks it for pose about three times a second instead of once. */
  actionShadow: boolean;
}>;

type RuntimeFeatureEnvironment = Readonly<{
  activeLearning?: string;
  modelLab?: string;
  videoSearch?: string;
  voiceAi?: string;
  wifiSensing?: string;
  posePosture?: string;
  actionShadow?: string;
}>;

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? '');
}

function disabled(value: string | undefined): boolean {
  return /^(0|false|no|off)$/i.test(value?.trim() ?? '');
}

/**
 * Optional modules are fail-closed. They add databases, device APIs or network
 * calls but are not needed for the live camera/inference path, so a missing or
 * misspelled deployment flag keeps them out of the dashboard entirely.
 *
 * Pose posture is the exception, because it is part of the inference path, not
 * a module beside it: it only reads same-origin, hash-pinned assets, runs in its
 * own worker, and any failure leaves posture to the box heuristic. It is on
 * unless the flag says off in so many words.
 */
export function runtimeFeaturesFromEnvironment(environment: RuntimeFeatureEnvironment): RuntimeFeatures {
  return Object.freeze({
    activeLearning: enabled(environment.activeLearning),
    modelLab: enabled(environment.modelLab),
    videoSearch: enabled(environment.videoSearch),
    voiceAi: enabled(environment.voiceAi),
    wifiSensing: enabled(environment.wifiSensing),
    posePosture: !disabled(environment.posePosture),
    actionShadow: !disabled(environment.posePosture) && enabled(environment.actionShadow),
  });
}

export const RUNTIME_FEATURES = runtimeFeaturesFromEnvironment({
  activeLearning: process.env.NEXT_PUBLIC_VISIONAI_ACTIVE_LEARNING,
  modelLab: process.env.NEXT_PUBLIC_VISIONAI_MODEL_LAB,
  videoSearch: process.env.NEXT_PUBLIC_VISIONAI_VIDEO_SEARCH,
  voiceAi: process.env.NEXT_PUBLIC_VISIONAI_VOICE_AI,
  wifiSensing: process.env.NEXT_PUBLIC_VISIONAI_WIFI_SENSING,
  posePosture: process.env.NEXT_PUBLIC_VISIONAI_POSE_POSTURE,
  actionShadow: process.env.NEXT_PUBLIC_VISIONAI_ACTION_SHADOW,
});

export const DISABLED_RUNTIME_FEATURE_LABELS = Object.freeze([
  ['activeLearning', 'Active Learning'],
  ['modelLab', 'Model Lab'],
  ['videoSearch', 'Video Search'],
  ['voiceAi', 'Voice/PTZ'],
  ['wifiSensing', 'Wi-Fi Sensing'],
  ['posePosture', 'Pose tư thế'],
] as const)
  .filter(([key]) => !RUNTIME_FEATURES[key])
  .map(([, label]) => label);
