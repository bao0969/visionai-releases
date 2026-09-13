/**
 * Region-of-interest geometry for a second detection pass.
 *
 * The detection loop downscales every frame to at most 960px wide before any model
 * sees it, which is fine for finding people and ruinous for finding what is in
 * their hands: a phone that is 30px wide at 1920 is 15px at 960, below what a
 * 640-input detector can resolve. Upscaling the already-downscaled canvas adds
 * nothing — the detail is gone. A crop taken from the *original* video frame keeps
 * it.
 *
 * Pure geometry, kept separate from the canvas work so the mapping back to frame
 * coordinates can be tested. Getting that mapping wrong does not fail loudly: it
 * produces correctly-shaped boxes in the wrong places.
 *
 * Whether this improves real accuracy is UNMEASURED. It costs one extra inference
 * per tracked person per pass, so it is off unless asked for, and the benefit has
 * to be shown on camera footage through lib/replay before it becomes a default.
 */

export type Box = Readonly<{ x1: number; y1: number; x2: number; y2: number }>;

export type RoiRequest = Readonly<{
  /** Person box, in the coordinate space of the downscaled working frame. */
  person: Box;
  /** Working-frame size the person box is expressed in. */
  frameWidth: number;
  frameHeight: number;
  /** Native size of the video, which is where the crop is actually taken from. */
  sourceWidth: number;
  sourceHeight: number;
  /** Square input size of the model the crop will be fed to. */
  inputSize: number;
  /** Fraction of the person's height, from the top, to keep. Hands and held
   * objects are in the upper body; cropping the legs spends resolution on pixels
   * that cannot contain a phone. */
  upperBodyFraction?: number;
  /** Margin around the region, as a fraction of its size. */
  marginFraction?: number;
}>;

export type Roi = Readonly<{
  /** Crop rectangle in *source* (native video) pixels. */
  source: Box;
  /** Where the crop lands inside the square model input, after letterboxing. */
  drawWidth: number;
  drawHeight: number;
  padX: number;
  padY: number;
  /** Scale from source pixels to model-input pixels. */
  scale: number;
  /** How much more detail this crop gives the model than the full working frame.
   * At or below 1 the crop is pointless and the caller should skip it. */
  magnification: number;
}>;

const DEFAULT_UPPER_BODY_FRACTION = 0.65;
const DEFAULT_MARGIN_FRACTION = 0.15;

export function computeRoi(request: RoiRequest): Roi | null {
  const {
    person, frameWidth, frameHeight, sourceWidth, sourceHeight, inputSize,
    upperBodyFraction = DEFAULT_UPPER_BODY_FRACTION,
    marginFraction = DEFAULT_MARGIN_FRACTION,
  } = request;
  if (!(frameWidth > 0 && frameHeight > 0 && sourceWidth > 0 && sourceHeight > 0 && inputSize > 0)) return null;

  const toSourceX = sourceWidth / frameWidth;
  const toSourceY = sourceHeight / frameHeight;
  const width = Math.max(0, person.x2 - person.x1);
  const height = Math.max(0, person.y2 - person.y1);
  if (width <= 0 || height <= 0) return null;

  const keptHeight = height * Math.min(1, Math.max(0.1, upperBodyFraction));
  const marginX = width * marginFraction;
  const marginY = keptHeight * marginFraction;

  const x1 = Math.max(0, (person.x1 - marginX) * toSourceX);
  const y1 = Math.max(0, (person.y1 - marginY) * toSourceY);
  const x2 = Math.min(sourceWidth, (person.x1 + width + marginX) * toSourceX);
  const y2 = Math.min(sourceHeight, (person.y1 + keptHeight + marginY) * toSourceY);
  if (x2 <= x1 || y2 <= y1) return null;

  const cropWidth = x2 - x1;
  const cropHeight = y2 - y1;
  const scale = Math.min(inputSize / cropWidth, inputSize / cropHeight);
  const drawWidth = Math.round(cropWidth * scale);
  const drawHeight = Math.round(cropHeight * scale);

  // Detail the model gets from the crop, relative to what it gets from the whole
  // working frame letterboxed into the same input. Below 1 means the crop is
  // larger than the frame scaled down, i.e. no gain.
  const fullFrameScale = Math.min(inputSize / sourceWidth, inputSize / sourceHeight);
  return {
    source: { x1, y1, x2, y2 },
    drawWidth,
    drawHeight,
    padX: Math.floor((inputSize - drawWidth) / 2),
    padY: Math.floor((inputSize - drawHeight) / 2),
    scale,
    magnification: scale / fullFrameScale,
  };
}

/** Map a detection from the ROI's model input back to working-frame coordinates.
 *
 * Two transforms compose here — model input to source pixels, then source to the
 * downscaled working frame everything else uses. Doing only the first puts boxes
 * at the right shape in the wrong place on every non-native-resolution camera. */
export function roiBoxToFrame(
  roi: Roi,
  box: Box,
  request: Pick<RoiRequest, 'frameWidth' | 'frameHeight' | 'sourceWidth' | 'sourceHeight'>,
): Box {
  const toFrameX = request.frameWidth / request.sourceWidth;
  const toFrameY = request.frameHeight / request.sourceHeight;
  const sourceX1 = roi.source.x1 + (box.x1 - roi.padX) / roi.scale;
  const sourceY1 = roi.source.y1 + (box.y1 - roi.padY) / roi.scale;
  const sourceX2 = roi.source.x1 + (box.x2 - roi.padX) / roi.scale;
  const sourceY2 = roi.source.y1 + (box.y2 - roi.padY) / roi.scale;
  return {
    x1: Math.max(0, Math.min(request.frameWidth, sourceX1 * toFrameX)),
    y1: Math.max(0, Math.min(request.frameHeight, sourceY1 * toFrameY)),
    x2: Math.max(0, Math.min(request.frameWidth, sourceX2 * toFrameX)),
    y2: Math.max(0, Math.min(request.frameHeight, sourceY2 * toFrameY)),
  };
}

/** Only worth an extra inference when the crop actually resolves more detail and
 * the person is small enough for that to matter. */
export function roiWorthRunning(
  roi: Roi | null,
  person: Box,
  frameWidth: number,
  minimumMagnification = 1.5,
  maximumPersonWidthRatio = 0.5,
): boolean {
  if (!roi) return false;
  if (roi.magnification < minimumMagnification) return false;
  const width = person.x2 - person.x1;
  return width / frameWidth <= maximumPersonWidthRatio;
}
