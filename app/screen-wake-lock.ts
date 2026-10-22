/**
 * Keeps a phone's screen on while the dashboard is monitoring.
 *
 * iPhone and Android dim and lock the screen after a minute or so without a
 * touch, and a locked phone stops its camera: a phone propped up as a camera
 * silently stopped watching. The Screen Wake Lock API (Safari 16.4+, Chrome 84+)
 * prevents that. The browser drops the lock whenever the page is hidden, so it
 * is asked for again each time the page becomes visible. A refusal (low-power
 * mode, an older browser) leaves monitoring running exactly as before.
 */
export type WakeLockSentinelLike = Readonly<{
  released: boolean;
  release(): Promise<void>;
}>;

export type WakeLockLike = Readonly<{
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}>;

export type VisibilityDocument = Readonly<{
  visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}>;

/** Holds the screen awake until the returned function is called. */
export function holdScreenAwake(doc: VisibilityDocument, wakeLock: WakeLockLike | undefined): () => void {
  if (!wakeLock || typeof wakeLock.request !== 'function') return () => {};
  let sentinel: WakeLockSentinelLike | null = null;
  let pending = false;
  let stopped = false;

  const acquire = () => {
    if (stopped || pending || doc.visibilityState !== 'visible') return;
    if (sentinel && !sentinel.released) return;
    pending = true;
    wakeLock.request('screen').then((granted) => {
      pending = false;
      // Released while the request was in flight: give the new lock straight back.
      if (stopped) void granted.release().catch(() => {});
      else sentinel = granted;
    }, () => {
      pending = false;
    });
  };

  doc.addEventListener('visibilitychange', acquire);
  acquire();
  return () => {
    stopped = true;
    doc.removeEventListener('visibilitychange', acquire);
    if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
    sentinel = null;
  };
}
