/**
 * A second, closer look for phones in a phone's own portrait camera.
 *
 * The COCO detector takes a 640 px square. A landscape PC webcam fills its
 * width; a phone held upright gives a 9:16 frame that is letterboxed to
 * 360x640, so every object reaches the model at about half the size. On the
 * owner's iPhone a phone lying on the desk scored 0.06 on the whole frame and
 * 0.39 on a full-width square around the middle (threshold 0.36).
 *
 * So on phones and tablets only, when the whole frame finds no phone, every
 * other cycle runs the detector once more on one full-width square of a
 * portrait frame. The square that found a phone is looked at again until it
 * stops finding one; otherwise the squares take turns. A tile box counts after
 * two scans of that square agree, and is held between tile scans for as long
 * as the PC fallback scan holds its boxes. PCs and landscape frames never tile.
 */
import { confirmSpatialDetections, freshSpatialDetections, type Detection } from './vision-base.ts';
import { isAppleMobileWebKit, type NavigatorLike } from './apple-mobile.ts';

/** Frames at least this much taller than wide are tiled (9:16 is 1.78). */
export const PHONE_TILE_MIN_ASPECT = 1.3;
/** Same hold as the PC fallback phone scan. */
export const PHONE_TILE_HOLD_MS = 1_200;

export type PhoneTile = Readonly<{ y: number; size: number }>;

export function isPhoneOrTablet(navigator: NavigatorLike | undefined): boolean {
  if (!navigator) return false;
  return isAppleMobileWebKit(navigator) || /\bAndroid\b/.test(navigator.userAgent);
}

/** Full-width squares from top to bottom, one more than needed to cover the
 * frame so a phone on a seam is whole in the square between. */
export function phoneTiles(frameWidth: number, frameHeight: number): PhoneTile[] {
  if (!(frameWidth > 0) || frameHeight < frameWidth * PHONE_TILE_MIN_ASPECT) return [];
  const size = Math.round(frameWidth);
  const count = Math.ceil(frameHeight / size) + 1;
  const travel = frameHeight - size;
  return Array.from({ length: count }, (_, index) => ({ y: Math.round(travel * index / (count - 1)), size }));
}

/** Tile-local boxes in frame pixels. */
export function mapTileDetections(detections: readonly Detection[], tile: PhoneTile): Detection[] {
  return detections.map((item) => ({ ...item, y1: item.y1 + tile.y, y2: item.y2 + tile.y }));
}

export type PhoneTileState = Readonly<{
  index: number;
  previous: Detection[];
  confirmed: Detection[];
  scannedAt: number;
}>;

export function createPhoneTileState(): PhoneTileState {
  return { index: 0, previous: [], confirmed: [], scannedAt: 0 };
}

/** The square to scan this cycle, or null when this cycle does not tile. */
export function phoneTileToScan(
  state: PhoneTileState,
  frameWidth: number,
  frameHeight: number,
  cycle: number,
): PhoneTile | null {
  if (cycle % 2 !== 1) return null;
  const tiles = phoneTiles(frameWidth, frameHeight);
  return tiles.length ? tiles[state.index % tiles.length] : null;
}

/** Records one tile scan (boxes already in frame pixels and verified). */
export function recordPhoneTileScan(state: PhoneTileState, found: Detection[], tileCount: number, now: number): PhoneTileState {
  const confirmed = confirmSpatialDetections(state.previous, found);
  // Stay on a square that is finding a phone; otherwise move on.
  const index = found.length ? state.index : (state.index + 1) % Math.max(tileCount, 1);
  return { index, previous: found, confirmed, scannedAt: now };
}

/** Confirmed tile boxes, while recent enough to stand for this frame. */
export function heldPhoneTileDetections(state: PhoneTileState, now: number): Detection[] {
  return freshSpatialDetections(state.confirmed, state.scannedAt, now, PHONE_TILE_HOLD_MS);
}
