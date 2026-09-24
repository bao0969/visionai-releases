'use client';

/**
 * Managing which RTSP/ONVIF cameras exist: list them, test one, remove one, or
 * add one by discovery or by hand.
 *
 * Lifted out of app/page.tsx unchanged. Desktop-only, and the caller still
 * decides that — this component renders whenever it is mounted, exactly as the
 * inline markup did behind `isDesktop && videoSource === 'rtsp'`.
 *
 * Two behaviours that are easy to lose and are deliberately preserved:
 *
 *   - test and remove are disabled while the camera is running, not merely
 *     while another action is in flight: both reach into a stream the detection
 *     loop is reading;
 *   - every button is also disabled while `cameraAction` is set, which is what
 *     stops a second ONVIF scan or add being started on top of the first.
 *
 * This panel takes camera credentials. It holds them only in the draft the
 * caller owns and passes straight back; nothing here logs, stores or formats a
 * password into a string. The RTSP placeholder uses the repository's Vietnamese
 * placeholder word `matkhau` on purpose — the secret scanner treats any other
 * password in an RTSP URL as a real leak.
 *
 * Presentational: no hooks, no state of its own, no fetching.
 */

import type { DesktopCamera, DiscoveredCamera } from './desktop-camera';

export type RtspDraft = Readonly<{ name: string; url: string; transcode: boolean }>;
export type OnvifDraft = Readonly<{
  discoveryId: string;
  name: string;
  username: string;
  password: string;
  transcode: boolean;
}>;

export type RtspCameraPanelProps = Readonly<{
  rtspCameras: readonly DesktopCamera[];
  running: boolean;
  /** Non-empty while an add/remove/test/scan is in flight; also the label shown. */
  cameraAction: string;
  rtspError: string;
  onTestCamera: (id: string) => void;
  onRemoveCamera: (id: string) => void;
  onvifCameras: readonly DiscoveredCamera[];
  onScanOnvif: () => void;
  onvifDraft: OnvifDraft;
  onOnvifDraftChange: (draft: OnvifDraft) => void;
  onAddOnvifCamera: () => void;
  rtspDraft: RtspDraft;
  onRtspDraftChange: (draft: RtspDraft) => void;
  onAddRtspCamera: () => void;
}>;

export default function RtspCameraPanel({
  rtspCameras,
  running,
  cameraAction,
  rtspError,
  onTestCamera,
  onRemoveCamera,
  onvifCameras,
  onScanOnvif,
  onvifDraft,
  onOnvifDraftChange,
  onAddOnvifCamera,
  rtspDraft,
  onRtspDraftChange,
  onAddRtspCamera,
}: RtspCameraPanelProps) {
  const acting = Boolean(cameraAction);

  return (
    <div className="rtsp-panel">
      <p className="eyebrow">CAMERA CORE · RTSP / ONVIF</p>
      <ul className="rtsp-list">
        {rtspCameras.map((camera) => (
          <li key={camera.id}>
            <div>
              <strong>{camera.name}</strong>
              <small>{camera.source.toUpperCase()} · {camera.address}{camera.transcode ? ' · chuyển mã H.265' : ''}</small>
              <small>Mã camera (cấu hình Mobile): {camera.id}</small>
            </div>
            <button type="button" disabled={running || acting} onClick={() => onTestCamera(camera.id)}>
              Kiểm tra
            </button>
            <button type="button" disabled={running || acting} onClick={() => onRemoveCamera(camera.id)}>
              Xóa
            </button>
          </li>
        ))}
        {!rtspCameras.length && <li className="rtsp-empty">Chưa có camera nào. Thêm bên dưới.</li>}
      </ul>
      <div className="onvif-box">
        <div className="onvif-heading">
          <div><strong>Tự động tìm camera trong mạng</strong><small>Hoạt động với camera có chuẩn ONVIF Profile S/T.</small></div>
          <button type="button" disabled={acting} onClick={onScanOnvif}>Quét ONVIF</button>
        </div>
        {onvifCameras.length > 0 && (
          <div className="rtsp-form onvif-form">
            <select
              value={onvifDraft.discoveryId}
              onChange={(event) => onOnvifDraftChange({ ...onvifDraft, discoveryId: event.target.value })}
            >
              {onvifCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name} · {camera.address}</option>)}
            </select>
            <input value={onvifDraft.name} placeholder="Tên gợi nhớ (không bắt buộc)" onChange={(event) => onOnvifDraftChange({ ...onvifDraft, name: event.target.value })} />
            <input value={onvifDraft.username} autoComplete="username" placeholder="Tài khoản camera" onChange={(event) => onOnvifDraftChange({ ...onvifDraft, username: event.target.value })} />
            <input type="password" value={onvifDraft.password} autoComplete="current-password" placeholder="Mật khẩu camera" onChange={(event) => onOnvifDraftChange({ ...onvifDraft, password: event.target.value })} />
            <label className="rtsp-check"><input type="checkbox" checked={onvifDraft.transcode} onChange={(event) => onOnvifDraftChange({ ...onvifDraft, transcode: event.target.checked })} />Buộc chuyển mã H.265</label>
            <button type="button" disabled={acting} onClick={onAddOnvifCamera}>Thêm camera đã chọn</button>
          </div>
        )}
      </div>
      <p className="rtsp-divider">HOẶC NHẬP RTSP THỦ CÔNG</p>
      <div className="rtsp-form">
        <input
          value={rtspDraft.name}
          placeholder="Tên (vd: Cửa trước)"
          onChange={(event) => onRtspDraftChange({ ...rtspDraft, name: event.target.value })}
        />
        <input
          value={rtspDraft.url}
          placeholder="rtsp://user:matkhau@192.168.1.50:554/stream1"
          onChange={(event) => onRtspDraftChange({ ...rtspDraft, url: event.target.value })}
        />
        <label className="rtsp-check">
          <input
            type="checkbox"
            checked={rtspDraft.transcode}
            onChange={(event) => onRtspDraftChange({ ...rtspDraft, transcode: event.target.checked })}
          />
          Camera dùng H.265 (cần chuyển mã, tốn CPU hơn)
        </label>
        <button type="button" disabled={acting} onClick={onAddRtspCamera}>Kiểm tra và thêm</button>
      </div>
      {cameraAction && <div className="camera-action"><span className="spinner" /> {cameraAction}</div>}
      {rtspError && <div className="error-banner">{rtspError}</div>}
    </div>
  );
}
