/** Evidence that this profile's numbers came from measuring the camera rather
 * than from guessing. Without it the profile is inert: a per-camera minimum
 * person size or a lens-distortion model that nobody calibrated will change
 * which alerts fire, and "we tuned it by eye on a few frames" is exactly the
 * failure mode a profile is supposed to prevent. */
export type CameraCalibration = Readonly<{
  calibratedAt: string;
  method: string;
  /** Resolution the measurements were taken at. A minimum in pixels means
   * nothing without it. */
  frameWidth: number;
  frameHeight: number;
  /** How many annotated frames the numbers came from. */
  sampleCount: number;
}>;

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
  calibration: CameraCalibration | null;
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
  const calibration = parseCalibration(raw.calibration);
  return {
    version: 1,
    cameraId: raw.cameraId,
    // Lens correction needs coefficients that were measured on this camera at a
    // known resolution; enabling it from a config file alone would warp every
    // box by an unverified amount.
    lens: {
      correctionEnabled: rawLens.correctionEnabled === true && calibration !== null && coefficients !== null,
      coefficients,
    },
    recognition: {
      minimumPersonPixels: Number(minimumPersonPixels),
      preferredSource: preferredSource as CameraProfile['recognition']['preferredSource'],
    },
    zones,
    calibration,
  };
}

function parseCalibration(value: unknown): CameraCalibration | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const calibratedAt = typeof raw.calibratedAt === 'string' ? raw.calibratedAt : '';
  const method = typeof raw.method === 'string' ? raw.method.trim() : '';
  const frameWidth = Number(raw.frameWidth);
  const frameHeight = Number(raw.frameHeight);
  const sampleCount = Number(raw.sampleCount);
  if (!Number.isFinite(Date.parse(calibratedAt)) || !method) return null;
  if (!Number.isInteger(frameWidth) || frameWidth <= 0) return null;
  if (!Number.isInteger(frameHeight) || frameHeight <= 0) return null;
  if (!Number.isInteger(sampleCount) || sampleCount <= 0) return null;
  return { calibratedAt, method, frameWidth, frameHeight, sampleCount };
}

/** Minimum person width, as a share of frame width, that this camera's profile
 * justifies — or null to keep the global default.
 *
 * Returns null for an uncalibrated profile on purpose. A per-camera minimum
 * changes which people are eligible for an alert at all, so it may only come from
 * a measurement, and the measurement's own resolution is what makes a pixel count
 * meaningful. */
export function profileMinimumWidthRatio(profile: CameraProfile): number | null {
  if (!profile.calibration) return null;
  return profile.recognition.minimumPersonPixels / profile.calibration.frameWidth;
}

export function describeCameraProfile(profile: CameraProfile): string {
  if (!profile.calibration) {
    return `${profile.cameraId}: chưa calibrate · dùng ngưỡng mặc định toàn hệ thống`;
  }
  const { calibration } = profile;
  return `${profile.cameraId}: calibrate ${calibration.calibratedAt} · ${calibration.method}`
    + ` · ${calibration.sampleCount} mẫu @ ${calibration.frameWidth}x${calibration.frameHeight}`
    + ` · người nhỏ nhất ${profile.recognition.minimumPersonPixels}px`
    + ` · lens correction ${profile.lens.correctionEnabled ? 'bật' : 'tắt'}`;
}
