export type FrameQualityReason = 'ok' | 'too-dark' | 'overexposed' | 'obstructed';

export type FrameAnalysis = {
  brightness: number;
  contrast: number;
  edge: number;
  motion: number;
  compromised: boolean;
  reason: FrameQualityReason;
  grayscale: Uint8Array;
};

// The decision thresholds used to be duplicated here, left over from when the
// decision logic lived in app/page.tsx. They now have exactly one home,
// DEFAULT_DECISION_OPTIONS in lib/ai/decision-engine.ts, which is what the live
// loop and the replay harness both evaluate against. Anything that needs to
// show or reason about a threshold reads it from there, so a number on screen
// cannot disagree with the number that fires the alert.

/** Keep async inference results scoped to the camera run that created them. */
export function isInferenceRunCurrent(
  running: boolean,
  expectedGeneration: number,
  currentGeneration: number,
) {
  return running && expectedGeneration === currentGeneration;
}

/**
 * Analyze a deliberately small RGBA sample (for example 64x36). This detects
 * unusable camera images, not malicious intent: the UI therefore reports it as
 * a system warning and waits for temporal confirmation.
 */
export function analyzeFrameSample(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  previousGrayscale?: Uint8Array | null,
): FrameAnalysis {
  const pixelCount = width * height;
  if (width <= 1 || height <= 1 || pixels.length < pixelCount * 4) {
    return {
      brightness: 0,
      contrast: 0,
      edge: 0,
      motion: 0,
      compromised: true,
      reason: 'obstructed',
      grayscale: new Uint8Array(),
    };
  }

  const grayscale = new Uint8Array(pixelCount);
  let sum = 0;
  let squareSum = 0;
  let edgeSum = 0;
  let edgeCount = 0;
  let motionSum = 0;
  const comparablePrevious = previousGrayscale?.length === pixelCount ? previousGrayscale : null;

  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const gray = Math.round(
      pixels[offset] * 0.299 + pixels[offset + 1] * 0.587 + pixels[offset + 2] * 0.114,
    );
    grayscale[index] = gray;
    sum += gray;
    squareSum += gray * gray;
    if (comparablePrevious) motionSum += Math.abs(gray - comparablePrevious[index]);
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) {
      edgeSum += Math.abs(gray - grayscale[index - 1]);
      edgeCount += 1;
    }
    if (y > 0) {
      edgeSum += Math.abs(gray - grayscale[index - width]);
      edgeCount += 1;
    }
  }

  const brightness = sum / pixelCount;
  const variance = Math.max(0, squareSum / pixelCount - brightness * brightness);
  const contrast = Math.sqrt(variance);
  const edge = edgeCount ? edgeSum / edgeCount : 0;
  const motion = comparablePrevious ? motionSum / pixelCount / 255 : 0;
  let reason: FrameQualityReason = 'ok';
  if (brightness < 11) reason = 'too-dark';
  else if (brightness > 248) reason = 'overexposed';
  else if (contrast < 4.5 && edge < 2.5) reason = 'obstructed';

  return {
    brightness,
    contrast,
    edge,
    motion,
    compromised: reason !== 'ok',
    reason,
    grayscale,
  };
}

export function cameraQualityMessage(reason: FrameQualityReason) {
  if (reason === 'too-dark') return 'Khung hình quá tối hoặc ống kính đang bị che.';
  if (reason === 'overexposed') return 'Khung hình bị lóa sáng nên không đủ dữ liệu nhận diện.';
  if (reason === 'obstructed') return 'Khung hình gần như đồng nhất; hãy kiểm tra ống kính hoặc hướng camera.';
  return 'Hình ảnh camera đủ chất lượng để nhận diện.';
}

export function updateCameraQualityTimer(
  previousReason: FrameQualityReason,
  since: number,
  nextReason: FrameQualityReason,
  now: number,
) {
  if (nextReason === 'ok') return { reason: 'ok' as const, since: 0 };
  if (previousReason !== nextReason || !since) return { reason: nextReason, since: now };
  return { reason: nextReason, since };
}
