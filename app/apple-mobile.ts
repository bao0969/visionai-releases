/**
 * iPhone and iPad, where every browser is Safari's WebKit underneath.
 *
 * ONNX Runtime Web only ships a threaded WebAssembly build, and it always asks
 * for a shared memory that may grow to 4 GB. WebKit on iOS refuses such
 * memories once a few exist ("RangeError: Out of memory"), worse after
 * reloads. The dashboard normally runs two ONNX Runtime copies (people/phones
 * on the page, knives in a worker) plus a pthread pool, so on these devices it
 * keeps one copy on one thread and leaves the knife detector off.
 */
export type NavigatorLike = Readonly<{
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}>;

export function isAppleMobileWebKit(navigator: NavigatorLike | undefined): boolean {
  if (!navigator) return false;
  if (/\b(iPhone|iPad|iPod)\b/.test(navigator.userAgent)) return true;
  // iPadOS Safari asks for desktop sites by default and then reports itself
  // as a Mac. Real Macs have no touch points.
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
}

/** A browser that refused WebAssembly memory, as opposed to any other failure. */
export function isWasmMemoryRefusal(reason: unknown): boolean {
  const name = reason instanceof Error ? reason.name : '';
  const message = reason instanceof Error ? reason.message : String(reason ?? '');
  return /out of memory|could not allocate memory|failed to allocate|memory allocation/i.test(message)
    || (name === 'RangeError' && /memory/i.test(message));
}
