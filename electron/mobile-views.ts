/**
 * The phone views the mobile gateway has open: one FFmpeg HLS process and one
 * temporary directory each, reachable by an unguessable token.
 *
 * A view used to outlive its camera. Deleting the camera on the desktop
 * stopped the desktop stream only, and the HLS route checked nothing but the
 * token and its 30-minute expiry, so a phone kept watching a camera the
 * operator had removed, with FFmpeg still logged in using its saved password.
 * Now a camera's views are revoked when it is deleted, and every HLS read
 * checks that the camera is still allowed.
 *
 * Free of `electron`, FFmpeg and relative imports so it runs under `node --test`
 * with fake processes. See electron/tsconfig.json.
 */

export type ViewProcess = { kill(): unknown };

export type MobileView<P extends ViewProcess = ViewProcess> = {
  token: string;
  cameraId: string;
  directory: string;
  process: P;
  expiresAt: number;
  lastReadAt: number;
};

export type ServeDecision<P extends ViewProcess> =
  | { ok: true; view: MobileView<P> }
  | { ok: false; status: 403; error: string };

export const VIEW_EXPIRED = 'Phiên xem đã hết hạn.';
export const VIEW_REVOKED = 'Camera không còn được phép xem trên điện thoại.';

export class MobileViewRegistry<P extends ViewProcess> {
  private readonly views = new Map<string, MobileView<P>>();
  private readonly cleanup: (directory: string) => void;

  /** `cleanup` removes a stopped view's directory; it runs once per view. */
  constructor(cleanup: (directory: string) => void) {
    this.cleanup = cleanup;
  }

  get size() {
    return this.views.size;
  }

  add(view: MobileView<P>) {
    this.views.set(view.token, view);
  }

  get(token: string) {
    return this.views.get(token);
  }

  /** Stop one view. Only the first stop kills and cleans up; later calls (the
   * process exit handler, a playlist timeout) are no-ops. */
  stop(view: MobileView<P>) {
    if (this.views.get(view.token) !== view) return false;
    this.views.delete(view.token);
    try { view.process.kill(); } catch { /* already gone */ }
    this.cleanup(view.directory);
    return true;
  }

  /** Revoke every view of a camera, e.g. after it was deleted. */
  stopCamera(cameraId: string) {
    let stopped = 0;
    for (const view of [...this.views.values()]) if (view.cameraId === cameraId && this.stop(view)) stopped += 1;
    return stopped;
  }

  stopAll() {
    for (const view of [...this.views.values()]) this.stop(view);
  }

  /** Stop views past their expiry or not read for `idleMs`. */
  reap(now: number, idleMs: number) {
    for (const view of [...this.views.values()]) if (now > view.expiresAt || now - view.lastReadAt > idleMs) this.stop(view);
  }

  /**
   * Whether an HLS read for `token` may be served. A view whose camera is no
   * longer allowed — deleted, or the store cannot say — is stopped on the spot.
   * `cameraAllowed` throwing counts as not allowed: fail closed.
   */
  serve(token: string, now: number, cameraAllowed: (cameraId: string) => boolean): ServeDecision<P> {
    const view = this.views.get(token);
    if (!view || now > view.expiresAt) return { ok: false, status: 403, error: VIEW_EXPIRED };
    let allowed = false;
    try { allowed = cameraAllowed(view.cameraId); } catch { allowed = false; }
    if (!allowed) {
      this.stop(view);
      return { ok: false, status: 403, error: VIEW_REVOKED };
    }
    view.lastReadAt = now;
    return { ok: true, view };
  }
}
