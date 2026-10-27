type Slot<T> = { current: T | null };

/** Deliberate Stop releases the current owner. Cancellation of an older start
 * must leave a replacement's player, FFmpeg handle and watchdog untouched. */
export function releaseCameraRun(
  owner: number,
  current: number,
  slots: { hls: Slot<{ destroy(): void }>; rtsp: Slot<{ stop(): Promise<void> }>; timer: Slot<number> },
  clearTimer: (timer: number) => void,
) {
  if (owner !== current) return;
  const timer = slots.timer.current;
  const hls = slots.hls.current;
  const rtsp = slots.rtsp.current;
  slots.timer.current = null;
  slots.hls.current = null;
  slots.rtsp.current = null;
  if (timer !== null) clearTimer(timer);
  hls?.destroy();
  void rtsp?.stop();
}
