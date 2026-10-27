/** Native HLS uses the same ticket/recovery owner as hls.js. In particular,
 * loadedmetadata must schedule the next ticket before its five-minute expiry. */
export function createNativeHlsPlayer(
  video: HTMLVideoElement,
  current: () => boolean,
  loaded: () => void,
  failed: () => void,
  flowing: () => void = () => {},
) {
  let disposed = false;
  const active = () => !disposed && current();
  const play = () => { if (active()) void video.play().catch(() => undefined); };
  const onLoaded = () => { if (active()) { loaded(); play(); } };
  const onError = () => { if (active()) failed(); };
  const onData = () => { if (active()) flowing(); };
  video.addEventListener('loadedmetadata', onLoaded);
  video.addEventListener('error', onError);
  video.addEventListener('loadeddata', onData);
  return {
    get liveSyncPosition() {
      return video.buffered.length ? Math.max(0, video.buffered.end(video.buffered.length - 1) - 2) : null;
    },
    loadSource(url: string) {
      if (!active()) return;
      video.src = url;
      video.load();
    },
    attachMedia() { /* The native element is already attached. */ },
    startLoad: play,
    recoverMediaError() { if (active()) { video.load(); play(); } },
    destroy() {
      disposed = true;
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      video.removeEventListener('loadeddata', onData);
    },
  };
}
