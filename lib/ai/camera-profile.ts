export type CameraProfile = Readonly<{
  version: 1;
  cameraId: string;
  lens: Readonly<{
    correctionEnabled: boolean;
    coefficients: readonly number[] | null;
  }>;
  recognition: Readonly<{
    minimumPersonPixels: number;
    preferredSource: 'auto' | 'rtsp' | 'imou' | 'webcam';
  }>;
  zones: Readonly<Record<string, unknown>>;
}>;

export function parseCameraProfile(value: unknown): CameraProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('camera profile không hợp lệ.');
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) throw new TypeError('camera profile version phải là 1.');
  if (typeof raw.cameraId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(raw.cameraId)) {
    throw new TypeError('cameraId không hợp lệ.');
  }
  const rawLens = raw.lens && typeof raw.lens === 'object' && !Array.isArray(raw.lens)
    ? raw.lens as Record<string, unknown> : {};
  const coefficients = Array.isArray(rawLens.coefficients)
    && rawLens.coefficients.every((item) => typeof item === 'number' && Number.isFinite(item))
    ? rawLens.coefficients as number[] : null;
  const rawRecognition = raw.recognition && typeof raw.recognition === 'object' && !Array.isArray(raw.recognition)
    ? raw.recognition as Record<string, unknown> : {};
  const minimumPersonPixels = rawRecognition.minimumPersonPixels ?? 40;
  if (!Number.isInteger(minimumPersonPixels) || Number(minimumPersonPixels) <= 0) {
    throw new RangeError('minimumPersonPixels phải là số nguyên dương.');
  }
  const preferredSource = rawRecognition.preferredSource ?? 'auto';
  if (!['auto', 'rtsp', 'imou', 'webcam'].includes(String(preferredSource))) {
    throw new TypeError('preferredSource không hợp lệ.');
  }
  const zones = raw.zones && typeof raw.zones === 'object' && !Array.isArray(raw.zones)
    ? raw.zones as Record<string, unknown> : {};
  return {
    version: 1,
    cameraId: raw.cameraId,
    lens: { correctionEnabled: rawLens.correctionEnabled === true, coefficients },
    recognition: {
      minimumPersonPixels: Number(minimumPersonPixels),
      preferredSource: preferredSource as CameraProfile['recognition']['preferredSource'],
    },
    zones,
  };
}
