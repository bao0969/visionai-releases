/**
 * The four states the operator sees at the top of the dashboard.
 *
 * Exactly one of them holds at a time, and none of them is "safe": whether the
 * scene is safe is the decision engine's call, made per frame, and is shown
 * beside the video. This only answers "is the system watching right now?".
 *
 *   - `idle`: no camera running and nothing failed;
 *   - `preparing`: models or the stream are loading;
 *   - `monitoring`: frames are arriving and being scored;
 *   - `fault`: the start failed, or a running stream stopped delivering new
 *     frames. A frozen stream keeps `running` true, so the frame clock's
 *     verdict is what turns a silent stall into a visible one.
 */

export type MonitorStatusInput = Readonly<{
  running: boolean;
  loading: boolean;
  /** The operator-facing start/run error, empty when there is none. */
  error: string;
  /** True while a running stream's frames are stale or undecodable. */
  feedStalled: boolean;
}>;

export type MonitorStatus = Readonly<{
  state: 'idle' | 'preparing' | 'monitoring' | 'fault';
  label: string;
}>;

export function describeMonitorStatus({ running, loading, error, feedStalled }: MonitorStatusInput): MonitorStatus {
  // A required-model rebuild pauses inference even while the previous run's
  // React state is still true. Only claim monitoring after startup completes.
  if (loading) return { state: 'preparing', label: 'Đang chuẩn bị' };
  if (running && feedStalled) return { state: 'fault', label: 'Mất tín hiệu' };
  if (running) return { state: 'monitoring', label: 'Đang giám sát' };
  if (error) return { state: 'fault', label: 'Lỗi' };
  return { state: 'idle', label: 'Chưa chạy' };
}
