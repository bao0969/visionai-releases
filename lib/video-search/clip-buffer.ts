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
  /** Narrower than plain Uint8Array on purpose: a Blob will not accept a view
   * that might sit on a SharedArrayBuffer, and every producer here allocates a
   * plain one anyway. */
  bytes: Uint8Array<ArrayBuffer>;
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
  parts: readonly Uint8Array<ArrayBuffer>[];
  startMs: number;
  endMs: number;
  byteLength: number;
}>;

export type ClipBuffer = {
  /** Record the init segment. Replacing it clears the fragments, which belong to
   * the stream it described. */
  setInitSegment(bytes: Uint8Array<ArrayBuffer>): void;
  push(fragment: ClipFragment): void;
  /** Everything retained, or null when nothing playable is held. */
  clip(): Clip | null;
  /** The clip covering up to `windowMs` before `atMs`, backed up to the retained
   * keyframe that opens the GOP containing the requested window. Null when no
   * keyframe is retained before the alert. */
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

  let initSegment: Uint8Array<ArrayBuffer> | null = null;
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
      const throughAlert = fragments.filter((fragment) => fragment.timestampMs <= atMs);
      if (!throughAlert.length) return null;

      // Find where the requested window begins, then walk backwards to the most
      // recent retained keyframe. The old implementation filtered out every
      // fragment before `earliest` first, making the promised backtrack
      // impossible and returning null for perfectly playable footage.
      let windowIndex = throughAlert.findIndex((fragment) => fragment.timestampMs >= earliest);
      if (windowIndex === -1) windowIndex = throughAlert.length - 1;

      let from = -1;
      for (let index = windowIndex; index >= 0; index -= 1) {
        if (throughAlert[index].keyframe) {
          from = index;
          break;
        }
      }
      // If the retained buffer starts in the middle of a GOP, use the first
      // keyframe after the requested boundary rather than manufacture a broken
      // clip from non-decodable leading fragments.
      if (from === -1) {
        from = throughAlert.findIndex((fragment, index) => index >= windowIndex && fragment.keyframe);
      }
      return from === -1 ? null : build(throughAlert.slice(from));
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

function sameBytes(left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>) {
  if (left.byteLength !== right.byteLength) return false;
  return left.every((value, index) => value === right[index]);
}

export type StoredClip = Readonly<{ id: string; clip: Clip }>;

export type ClipStoreLimits = Readonly<{ maxEntries: number; maxBytes: number }>;

/**
 * Trim the clips kept for review, newest first.
 *
 * Counting entries alone bounds nothing here: one clip can be several megabytes
 * and another a few hundred kilobytes, so a fixed count is a fixed number of
 * unknowns. Both limits apply, and the newest entry is always kept — a clip cut
 * for the alert the operator is looking at right now must not be the one thrown
 * away to make room.
 */
export function boundClipStore(
  entries: readonly StoredClip[],
  limits: ClipStoreLimits,
): StoredClip[] {
  const kept: StoredClip[] = [];
  let bytes = 0;
  for (const entry of entries.slice(0, Math.max(1, limits.maxEntries))) {
    if (kept.length && bytes + entry.clip.byteLength > limits.maxBytes) break;
    kept.push(entry);
    bytes += entry.clip.byteLength;
  }
  return kept;
}
