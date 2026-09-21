'use client';

/**
 * Operator-facing state for the live camera and inference pipeline.
 *
 * This is deliberately presentational: the camera loop remains the only owner
 * of state and timing. Keeping every label and the evidence opt-in controlled
 * by props prevents this panel from starting a second lifecycle of its own.
 */

export type SystemSignalLevel = 'idle' | 'safe' | 'warning' | 'danger';

export type DeliveryState = Readonly<{
  pending: number;
  failed: number;
  lastError: string | null;
}>;

export type SystemStatePanelProps = Readonly<{
  level: SystemSignalLevel;
  headline: string;
  detail: string;
  postureState: string;
  phoneState: string;
  dangerState: string;
  knifeState: string;
  intrusionState: string;
  cameraQualityState: string;
  frameState: string;
  modelRegistryState: string;
  perfState: string;
  deliveryState: DeliveryState;
  wifiStateLabel: string;
  collectFullFrames: boolean;
  evidenceFullFrameLimit: number;
  onEvidenceCollectionChange: (enabled: boolean) => void;
  loadingText: string;
}>;

export default function SystemStatePanel({
  level,
  headline,
  detail,
  postureState,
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
  evidenceFullFrameLimit,
  onEvidenceCollectionChange,
  loadingText,
}: SystemStatePanelProps) {
  return (
    <div className={`side-panel signal-${level}`}>
      <p className="eyebrow">TRẠNG THÁI HỆ THỐNG</p>
      <h2>{headline}</h2>
      <p className="status-copy">{detail}</p>
      <div className="metric"><span><i className="dot posture" />Tư thế</span><strong>{postureState}</strong></div>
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
            onChange={(event) => onEvidenceCollectionChange(event.target.checked)}
          />
          {' '}
          {collectFullFrames ? `Bật · giữ tối đa ${evidenceFullFrameLimit} ảnh gần nhất` : 'Tắt · chỉ giữ ảnh thu nhỏ'}
        </strong>
      </label>
      <div className="notice">{loadingText}</div>
    </div>
  );
}
