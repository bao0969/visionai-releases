/**
 * The last few seconds of a camera, kept in memory so an alert can carry a clip
 * instead of a single frame.
 *
 * Evidence today is one JPEG taken at the moment a behaviour was confirmed. A
 * still frame cannot answer the question the operator actually asks — what
 * happened just before — and by the time anyone looks, the moment is gone.
 *
 * This holds the fragments that have already been fed to the player, so a clip
 * costs no extra decoding and no second connection to the camera. Two things
 * make it safe to leave running for a shift:
 *
 *  - it is bounded twice, by bytes and by duration, and the older end is dropped
 *    first;
 *  - the initialisation segment is kept out of that eviction, because a run of
 *    media fragments without it is not playable, and dropping it would turn the
 *    whole buffer into bytes nobody can open.
 *
 * A clip always begins at a keyframe fragment. Starting mid-GOP produces a file
 * that decodes to grey blocks until the next keyframe, which reads as a broken
 * camera rather than as the evidence it is.
 */

export type ClipFragment = Readonly<{
  bytes: Uint8Array;
  /** Media time this fragment starts at, in milliseconds. */
  timestampMs: number;
  /** Whether this fragment can start a clip on its own. */
  keyframe: boolean;
}>;

export type ClipBufferOptions = Readonly<{
  /** Total media bytes retained, not counting the init segment. */
  maxBytes?: number;
  /** How far back the buffer reaches. */
  maxDurationMs?: number;
}>;

export type Clip = Readonly<{
  /** Init segment first, then the fragments, ready to concatenate. */
  parts: readonly Uint8Array[];
  startMs: number;
  endMs: number;
  byteLength: number;
}>;

export type ClipBuffer = {
  /** Record the init segment. Replacing it clears the fragments, which belong to
   * the stream it described. */
  setInitSegment(bytes: Uint8Array): void;
  push(fragment: ClipFragment): void;
  /** Everything retained, or null when nothing playable is held. */
  clip(): Clip | null;
  /** The clip covering up to `windowMs` before `atMs`, trimmed to start at a
   * keyframe. Null when no keyframe is retained in range. */
  clipAround(atMs: number, windowMs: number): Clip | null;
  byteLength(): number;
  durationMs(): number;
  clear(): void;
};

const DEFAULT_MAX_BYTES = 6 * 1024 * 1024;
const DEFAULT_MAX_DURATION_MS = 15_000;

export function createClipBuffer(options: ClipBufferOptions = {}): ClipBuffer {
  const maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_BYTES);
  const maxDurationMs = Math.max(1, options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS);

  let initSegment: Uint8Array | null = null;
  let fragments: ClipFragment[] = [];
  let bytes = 0;

  const dropOldest = () => {
    const removed = fragments.shift();
    if (removed) bytes -= removed.bytes.byteLength;
  };

  /** Evict from the old end until both limits hold. The newest fragment is never
   * evicted: a buffer that drops what just arrived has nothing to offer the
   * alert that is about to be raised. */
  const evict = () => {
    while (fragments.length > 1 && bytes > maxBytes) dropOldest();
    const newest = fragments.at(-1);
    if (!newest) return;
    while (fragments.length > 1 && newest.timestampMs - fragments[0].timestampMs > maxDurationMs) {
      dropOldest();
    }
  };

  const build = (selected: readonly ClipFragment[]): Clip | null => {
    if (!initSegment || !selected.length) return null;
    const parts = [initSegment, ...selected.map((fragment) => fragment.bytes)];
    return {
      parts,
      startMs: selected[0].timestampMs,
      endMs: selected[selected.length - 1].timestampMs,
      byteLength: parts.reduce((total, part) => total + part.byteLength, 0),
    };
  };

  return {
    setInitSegment(nextInit) {
      // Fragments describe the stream the previous init segment opened. Keeping
      // them across a codec or resolution change would produce a file that opens
      // and then falls apart partway through.
      if (initSegment && !sameBytes(initSegment, nextInit)) {
        fragments = [];
        bytes = 0;
      }
      initSegment = nextInit;
    },
    push(fragment) {
      // Out-of-order arrival would make the duration bound meaningless, and a
      // clip assembled from it would not play in the order it was recorded.
      const newest = fragments.at(-1);
      if (newest && fragment.timestampMs < newest.timestampMs) return;
      fragments.push(fragment);
      bytes += fragment.bytes.byteLength;
      evict();
    },
    clip() {
      const from = fragments.findIndex((fragment) => fragment.keyframe);
      return from === -1 ? null : build(fragments.slice(from));
    },
    clipAround(atMs, windowMs) {
      const earliest = atMs - Math.max(0, windowMs);
      const inRange = fragments.filter(
        (fragment) => fragment.timestampMs >= earliest && fragment.timestampMs <= atMs,
      );
      // Back up to the keyframe that opens the GOP the window lands in, even if
      // it sits slightly before the window: a clip that starts mid-GOP decodes
      // to grey blocks, which reads as a broken camera.
      const from = inRange.findIndex((fragment) => fragment.keyframe);
      if (from === -1) return null;
      return build(inRange.slice(from));
    },
    byteLength: () => bytes,
    durationMs: () => {
      const oldest = fragments[0];
      const newest = fragments.at(-1);
      return oldest && newest ? newest.timestampMs - oldest.timestampMs : 0;
    },
    clear() {
      fragments = [];
      bytes = 0;
      initSegment = null;
    },
  };
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  return left.every((value, index) => value === right[index]);
}
