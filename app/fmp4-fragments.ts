/**
 * Incremental top-level ISO-BMFF parser used only for recording evidence clips.
 * IPC/stdout chunks are arbitrary: an 8-byte `moof` header may be split across
 * two reads, or several complete boxes may arrive in one read. The player can
 * append those chunks directly, but a recorder must reconstruct real fragment
 * boundaries before it can cut a playable MP4.
 */

export type RecordedFragment = Readonly<{
  bytes: Uint8Array<ArrayBuffer>;
  timestampMs: number;
  keyframe: true;
}>;

export type FragmentAssembly = Readonly<{
  initSegment?: Uint8Array<ArrayBuffer>;
  fragments: readonly RecordedFragment[];
}>;

export type Fmp4FragmentAssembler = {
  push(bytes: Uint8Array<ArrayBuffer>, mediaTimeMs: number): FragmentAssembly;
  reset(): void;
};

type BoxHeader = Readonly<{
  size: number;
  type: string;
  complete: boolean;
  extendsToEnd: boolean;
}>;

function uint32(bytes: Uint8Array<ArrayBuffer>, offset: number) {
  return (
    bytes[offset] * 0x1000000
    + bytes[offset + 1] * 0x10000
    + bytes[offset + 2] * 0x100
    + bytes[offset + 3]
  );
}

function boxHeader(bytes: Uint8Array<ArrayBuffer>, offset: number): BoxHeader | null {
  if (bytes.byteLength - offset < 8) return null;
  const size32 = uint32(bytes, offset);
  const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
  let size = size32;
  let headerBytes = 8;
  let extendsToEnd = false;

  if (size32 === 1) {
    if (bytes.byteLength - offset < 16) return null;
    const high = uint32(bytes, offset + 8);
    const low = uint32(bytes, offset + 12);
    // JS numbers are exact for integers only up to 2^53-1. A media box anywhere
    // near that size is invalid for this live stream, so refuse to guess.
    if (high > 0x1fffff) return null;
    size = high * 0x100000000 + low;
    headerBytes = 16;
  } else if (size32 === 0) {
    // A size-0 box consumes the rest of the file. A live stream has no EOF yet,
    // so there is no following top-level boundary we can prove from these bytes.
    size = bytes.byteLength - offset;
    extendsToEnd = true;
  }

  if (size < headerBytes) return null;
  return { size, type, complete: offset + size <= bytes.byteLength, extendsToEnd };
}

/** Find a top-level `moof`, never a byte sequence that merely occurs inside mdat.
 *
 * Once every box before an offset has been walked using its declared size, the
 * 8-byte header at that offset is enough to prove a new top-level `moof` starts
 * there. We do not need to wait for the whole moof payload to arrive. This is
 * important for live IPC because the next fragment header often arrives before
 * the rest of that fragment. */
function findMoof(bytes: Uint8Array<ArrayBuffer>, afterFirst = false) {
  let offset = 0;
  let seenMoof = false;
  while (offset < bytes.byteLength) {
    const box = boxHeader(bytes, offset);
    if (!box) return -1;

    if (box.type === 'moof') {
      if (!afterFirst || seenMoof) return offset;
      seenMoof = true;
    }

    // A non-target box must be fully present before we can prove where the next
    // top-level box begins. Size-0 boxes extend to EOF, so no later boundary can
    // be established in a live stream.
    if (!box.complete || box.extendsToEnd) return -1;
    offset += box.size;
  }
  return -1;
}

export function concatFmp4(parts: readonly Uint8Array<ArrayBuffer>[]) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

function ownedSlice(bytes: Uint8Array<ArrayBuffer>, start: number, end = bytes.byteLength) {
  const copy = new Uint8Array(Math.max(0, end - start));
  copy.set(bytes.subarray(start, end));
  return copy;
}

export function createFmp4FragmentAssembler(): Fmp4FragmentAssembler {
  let buffer = new Uint8Array(0);
  let initComplete = false;
  let fragmentStartedAtMs: number | null = null;

  return {
    push(bytes, mediaTimeMs) {
      if (!bytes.byteLength) return { fragments: [] };
      buffer = buffer.byteLength ? concatFmp4([buffer, bytes]) : ownedSlice(bytes, 0);
      let initSegment: Uint8Array<ArrayBuffer> | undefined;
      const fragments: RecordedFragment[] = [];

      if (!initComplete) {
        const firstMoof = findMoof(buffer);
        if (firstMoof < 0) return { fragments };
        if (firstMoof !== 0) initSegment = ownedSlice(buffer, 0, firstMoof);
        // firstMoof === 0 means this attach did not provide new init bytes. Keep
        // the prior clip-buffer init segment rather than inventing one.
        buffer = ownedSlice(buffer, firstMoof);
        initComplete = true;
        fragmentStartedAtMs = mediaTimeMs;
      }

      while (buffer.byteLength) {
        const nextMoof = findMoof(buffer, true);
        if (nextMoof < 0) break;
        if (fragmentStartedAtMs === null) fragmentStartedAtMs = mediaTimeMs;
        fragments.push({
          bytes: ownedSlice(buffer, 0, nextMoof),
          timestampMs: fragmentStartedAtMs,
          keyframe: true,
        });
        buffer = ownedSlice(buffer, nextMoof);
        fragmentStartedAtMs = mediaTimeMs;
      }

      return { initSegment, fragments };
    },
    reset() {
      buffer = new Uint8Array(0);
      initComplete = false;
      fragmentStartedAtMs = null;
    },
  };
}
