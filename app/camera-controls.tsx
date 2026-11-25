'use client';

/**
 * The camera control strip: what to watch, which device, start/stop, and the
 * live readouts.
 *
 * Three disabled rules are easy to lose in a rewrite:
 *
 *   - the source-type and device pickers are disabled while the camera is
 *     running or loading, because switching either mid-stream would swap the
 *     track under a detection loop that is mid-frame;
 *   - the device picker is additionally disabled for `imou`, whose stream comes
 *     from the vendor cloud and has no local device to choose;
 *   - the RTSP option only exists on desktop, because it needs a local FFmpeg
 *     process.
 *
 * Presentational: no hooks, no state, no fetching.
 */

import type { DesktopCamera } from './desktop-camera';
import type { VideoSource } from './camera-source';

export type CameraControlsProps = Readonly<{
  videoSource: VideoSource;
  onVideoSourceChange: (source: VideoSource) => void;
  /** Desktop build only; gates the RTSP option and everything behind it. */
  isDesktop: boolean;
  running: boolean;
  loading: boolean;
  cameras: readonly MediaDeviceInfo[];
  selectedCameraId: string;
  onSelectedCameraIdChange: (deviceId: string) => void;
  rtspCameras: readonly DesktopCamera[];
  selectedRtspId: string;
  onSelectedRtspIdChange: (id: string) => void;
  /** Loadable manifest entries only; unpublished placeholders are not progress. */
  loadedModels: number;
  totalModels: number | null;
  backend: string;
  fps: number;
  onStartCamera: () => void;
  onStopCamera: () => void;
  onScanFace: () => void;
}>;

/** The name the device picker shows for the selected webcam. A select with no
 * matching value shows its first option, so an unmatched id names that one. */
export function webcamName(cameras: readonly MediaDeviceInfo[], selectedCameraId: string): string {
  if (!cameras.length) return 'Camera mặc định';
  const index = Math.max(0, cameras.findIndex((camera) => camera.deviceId === selectedCameraId));
  return cameras[index].label || `Camera ${index + 1}`;
}

export default function CameraControls({
  videoSource,
  onVideoSourceChange,
  isDesktop,
  running,
  loading,
  cameras,
  selectedCameraId,
  onSelectedCameraIdChange,
  rtspCameras,
  selectedRtspId,
  onSelectedRtspIdChange,
  loadedModels,
  totalModels,
  backend,
  fps,
  onStartCamera,
  onStopCamera,
  onScanFace,
}: CameraControlsProps) {
  const busy = running || loading;

  return (
    <div className="camera-controls">
      <div className="camera-actions">
        <label className="camera-picker">
          <span className="mini-label">Loại nguồn</span>
          <select
            value={videoSource}
            disabled={busy}
            onChange={(event) => onVideoSourceChange(event.target.value as VideoSource)}
            aria-label="Chọn loại nguồn video"
          >
            <option value="webcam">Webcam / OBS Virtual Camera</option>
            <option value="imou">Imou Cloud</option>
            {isDesktop && <option value="rtsp">Camera RTSP · mọi hãng</option>}
          </select>
        </label>
        <label className="camera-picker">
          <span className="mini-label">Thiết bị</span>
          {videoSource === 'imou' ? (
            <select value="imou" disabled aria-label="Nguồn camera Imou">
              <option value="imou">Camera Imou đã cấu hình</option>
            </select>
          ) : videoSource === 'rtsp' ? (
            <select
              value={selectedRtspId}
              disabled={busy}
              onChange={(event) => onSelectedRtspIdChange(event.target.value)}
              aria-label="Chọn camera RTSP"
            >
              {!rtspCameras.length && <option value="">Chưa thêm camera nào</option>}
              {rtspCameras.map((camera) => (
                <option key={camera.id} value={camera.id}>{camera.name}</option>
              ))}
            </select>
          ) : (
            <select
              value={selectedCameraId}
              disabled={busy}
              onChange={(event) => onSelectedCameraIdChange(event.target.value)}
              aria-label="Chọn camera"
            >
              {!cameras.length && <option value="">Camera mặc định</option>}
              {cameras.map((camera, index) => (
                <option key={camera.deviceId || `camera-${index}`} value={camera.deviceId}>
                  {camera.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
          )}
        </label>
        <div className="camera-action-buttons">
          {running ? (
            <button className="stop-button" type="button" onClick={onStopCamera}>Dừng camera</button>
          ) : (
            <button className="start-button" type="button" onClick={onStartCamera} disabled={loading} aria-busy={loading}>
              {loading ? <><span className="spinner" aria-hidden="true" /> Đang chuẩn bị</> : 'Bật camera'}
            </button>
          )}
          <button className="face-scan-button" type="button" onClick={onScanFace} aria-controls="face-registration">
            Quét khuôn mặt
          </button>
        </div>
      </div>
      <div className="camera-readouts">
        <span>Model <strong>{loadedModels}/{totalModels ?? '—'} khả dụng</strong></span>
        <span>Xử lý <strong>{backend}</strong></span>
        <span>Tốc độ <strong>{fps || '—'} FPS</strong></span>
      </div>
    </div>
  );
}
