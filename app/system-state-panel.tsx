'use client';

/**
 * The operator's status column: one headline, one line of detail, and a metric
 * per signal the system can actually observe.
 *
 * Two things here are load-bearing:
 *
 *   - `signal-${level}` is what colours the whole panel (globals.css styles
 *     `signal-warning` and `signal-danger`), so the level stays a closed union
 *     rather than a free string. Three of its values are the decision engine's
 *     own `decision.level`; `idle` is the page's pre-camera state and has no
 *     engine equivalent;
 *   - "Khung hình" is media progress, not wall clock (the inline note says
 *     why), and is not interchangeable with the FPS readout in the camera
 *     strip, which keeps counting happily over a frozen stream.
 *
 * What the operator acts on (posture, phone, knife, zone, the feed itself)
 * sits on top. The technical readouts are kept, every one of them, under a
 * closed "Chẩn đoán kỹ thuật" disclosure, except a failed alert sync, which is
 * lifted out of it: an alert that never reached the server is not a detail.
 *
 * The evidence checkbox writes personal data: turning it on makes the app keep
 * full-resolution frames. This component only reports the state and the cap;
 * the caller owns the storage, the retention bound and the persistence.
 *
 * Presentational: no hooks, no state, no fetching.
 */

export type SignalLevel = 'idle' | 'safe' | 'warning' | 'danger';

export type DeliveryState = Readonly<{
  pending: number;
  failed: number;
  lastError: string | null;
}>;

export type SystemStatePanelProps = Readonly<{
  level: SignalLevel;
  headline: string;
  detail: string;
  postureState: string;
  /** Pose model running in shadow: measured and shown, never alerting. */
  poseShadowState: string;
  /** Action shadow tally, or null when NEXT_PUBLIC_VISIONAI_ACTION_SHADOW is off. */
  actionShadowState: string | null;
  phoneState: string;
  dangerState: string;
  knifeState: string;
  intrusionState: string;
  cameraQualityState: string;
  /** Media progress, not wall clock — see the note above. */
  frameState: string;
  modelRegistryState: string;
  perfState: string;
  deliveryState: DeliveryState;
  wifiStateLabel: string;
  collectFullFrames: boolean;
  onCollectFullFramesChange: (enabled: boolean) => void;
  /** How many full-resolution frames the caller retains; shown, not enforced. */
  fullFrameLimit: number;
  loadingText: string;
}>;

export default function SystemStatePanel({
  level,
  headline,
  detail,
  postureState,
  poseShadowState,
  actionShadowState,
  phoneState,
  dangerState,
  knifeState,
  intrusionState,
  cameraQualityState,
  frameState,
  modelRegistryState,
  perfState,
  deliveryState,
  wifiStateLabel,
  collectFullFrames,
  onCollectFullFramesChange,
  fullFrameLimit,
  loadingText,
}: SystemStatePanelProps) {
  const syncLabel = deliveryState.failed
    ? `${deliveryState.failed} chưa lưu được · ${deliveryState.lastError ?? 'lỗi không rõ'}`
    : deliveryState.pending
      ? `Đang gửi ${deliveryState.pending}`
      : 'Đã đồng bộ';

  return (
    <section className={`side-panel signal-${level}`} aria-labelledby="system-state-heading">
      <p className="eyebrow">Tình trạng giám sát</p>
      <h2 id="system-state-heading">{headline}</h2>
      <p className="status-copy">{detail}</p>
      <dl className="state-list">
        <div className="metric"><dt>Tư thế</dt><dd>{postureState}</dd></div>
        <div className="metric"><dt>Điện thoại</dt><dd>{phoneState}</dd></div>
        <div className="metric"><dt>Dao (chưa kiểm chứng camera thật)</dt><dd>{knifeState}</dd></div>
        <div className="metric"><dt>Vùng cấm</dt><dd>{intrusionState}</dd></div>
        {/* Media progress, not wall clock: a frozen stream keeps readyState
            healthy, so this is the only honest "is the feed alive" signal. */}
        <div className="metric"><dt>Khung hình</dt><dd>{frameState}</dd></div>
        {deliveryState.failed > 0 && (
          <div className="metric metric-alert" role="status"><dt>Đồng bộ cảnh báo</dt><dd>{syncLabel}</dd></div>
        )}
      </dl>
      <p className="state-unavailable"><span>Nguy hiểm</span> {dangerState}</p>
      <details className="state-details">
        <summary>Chẩn đoán kỹ thuật</summary>
        <dl className="state-list">
          <div className="metric"><dt>Tư thế · pose (khớp xương, so với hộp)</dt><dd>{poseShadowState}</dd></div>
          {actionShadowState !== null && (
            <div className="metric"><dt>Hành động · đánh nhau/ngã (thử, không cảnh báo)</dt><dd>{actionShadowState}</dd></div>
          )}
          <div className="metric"><dt>Chất lượng ảnh</dt><dd>{cameraQualityState}</dd></div>
          <div className="metric"><dt>Model</dt><dd>{modelRegistryState}</dd></div>
          <div className="metric"><dt>Hiệu năng</dt><dd className="mono">{perfState}</dd></div>
          {deliveryState.failed === 0 && (
            <div className="metric"><dt>Đồng bộ cảnh báo</dt><dd>{syncLabel}</dd></div>
          )}
          <div className="metric"><dt>Wi‑Fi CSI</dt><dd>{wifiStateLabel}</dd></div>
        </dl>
        <label className="state-toggle">
          <input
            type="checkbox"
            checked={collectFullFrames}
            onChange={(event) => onCollectFullFramesChange(event.target.checked)}
          />
          <span>
            Lưu khung hình gốc để review
            <small>{collectFullFrames ? `Bật · giữ tối đa ${fullFrameLimit} ảnh gần nhất` : 'Tắt · chỉ giữ ảnh thu nhỏ'}</small>
          </span>
        </label>
        <div className="notice">{loadingText}</div>
      </details>
    </section>
  );
}
