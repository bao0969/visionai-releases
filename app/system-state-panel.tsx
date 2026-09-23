'use client';

/**
 * The operator's status column: one headline, one line of detail, and a metric
 * per signal the system can actually observe.
 *
 * Lifted out of app/page.tsx with its markup and class names unchanged. Two
 * things here are load-bearing and are the reason this is a verbatim move:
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
  return (
    <div className={`side-panel signal-${level}`}>
      <p className="eyebrow">TRẠNG THÁI HỆ THỐNG</p>
      <h2>{headline}</h2>
      <p className="status-copy">{detail}</p>
      <div className="metric"><span><i className="dot posture" />Tư thế</span><strong>{postureState}</strong></div>
      <div className="metric"><span><i className="dot posture" />Tư thế · pose (shadow, không cảnh báo)</span><strong>{poseShadowState}</strong></div>
      <div className="metric"><span><i className="dot phone" />Điện thoại</span><strong>{phoneState}</strong></div>
      <div className="metric"><span><i className="dot danger" />Nguy hiểm</span><strong>{dangerState}</strong></div>
      <div className="metric"><span><i className="dot danger" />Dao (chưa kiểm chứng camera thật)</span><strong>{knifeState}</strong></div>
      <div className="metric"><span><i className="dot intrusion" />Vùng cấm</span><strong>{intrusionState}</strong></div>
      <div className="metric"><span><i className="dot quality" />Chất lượng ảnh</span><strong>{cameraQualityState}</strong></div>
      {/* Media progress, not wall clock: a frozen stream keeps readyState
          healthy, so this is the only honest "is the feed alive" signal. */}
      <div className="metric"><span><i className="dot quality" />Khung hình</span><strong>{frameState}</strong></div>
      <div className="metric"><span><i className="dot sensing" />Model</span><strong>{modelRegistryState}</strong></div>
      <div className="metric"><span><i className="dot quality" />Hiệu năng</span><strong>{perfState}</strong></div>
      <div className="metric">
        <span><i className="dot sensing" />Đồng bộ cảnh báo</span>
        <strong>
          {deliveryState.failed
            ? `${deliveryState.failed} chưa lưu được · ${deliveryState.lastError ?? 'lỗi không rõ'}`
            : deliveryState.pending
              ? `Đang gửi ${deliveryState.pending}`
              : 'Đã đồng bộ'}
        </strong>
      </div>
      <div className="metric"><span><i className="dot sensing" />Wi‑Fi CSI</span><strong>{wifiStateLabel}</strong></div>
      <label className="metric" style={{ cursor: 'pointer' }}>
        <span><i className="dot quality" />Lưu khung hình gốc để review</span>
        <strong>
          <input
            type="checkbox"
            checked={collectFullFrames}
            onChange={(event) => onCollectFullFramesChange(event.target.checked)}
          />
          {' '}
          {collectFullFrames ? `Bật · giữ tối đa ${fullFrameLimit} ảnh gần nhất` : 'Tắt · chỉ giữ ảnh thu nhỏ'}
        </strong>
      </label>
      <div className="notice">{loadingText}</div>
    </div>
  );
}
