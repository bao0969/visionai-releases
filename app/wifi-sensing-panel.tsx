'use client';

/**
 * The ESP32 Wi-Fi CSI sensor: its connection state, its last reading, and the
 * one button that opens or closes the serial port.
 *
 * Lifted out of app/page.tsx unchanged. What the markup encodes:
 *
 *   - `sample` is the *fresh* sample and `lastSample` is whatever arrived last.
 *     The readings render from `sample` alone, so a stale sensor shows "—"
 *     rather than a number the operator would read as current; only the device
 *     name falls back to `lastSample`, because a name does not go stale;
 *   - connect is disabled when the browser has no Web Serial support and while
 *     a connection is already being opened, which is what stops a second port
 *     request stacking on the first;
 *   - this is a supplementary sensor. It covers the camera's blind spots and
 *     never replaces a detection, which is why it reports rather than alerts.
 *
 * Presentational: no hooks, no state, no fetching. The caller owns the port.
 */

import type { WifiConnectionStatus } from './use-wifi-sensing';
import type { WifiSensingSample } from './wifi-sensing';

export type WifiSensingPanelProps = Readonly<{
  status: WifiConnectionStatus;
  /** Uppercase label for the heading; the caller derives it from the status. */
  statusLabel: string;
  /** The last reading still considered fresh, or null. */
  sample: WifiSensingSample | null;
  /** The last reading that arrived at all, fresh or not. */
  lastSample: WifiSensingSample | null;
  error: string;
  supported: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
}>;

export default function WifiSensingPanel({
  status,
  statusLabel,
  sample,
  lastSample,
  error,
  supported,
  onConnect,
  onDisconnect,
}: WifiSensingPanelProps) {
  return (
    <div className={`wifi-panel wifi-${status}`}>
      <div className="wifi-heading">
        <div><p className="eyebrow">CẢM BIẾN BỔ SUNG</p><h2>Wi‑Fi Sensing</h2></div>
        <span>{statusLabel}</span>
      </div>
      <p className="wifi-copy">ESP32 gửi trạng thái hiện diện và chuyển động qua USB Serial. Dữ liệu chỉ được dùng để bổ sung vùng mù của camera.</p>
      <div className="wifi-grid">
        <div><span>HIỆN DIỆN</span><strong>{sample ? sample.presence ? 'Có người' : 'Không có người' : '—'}</strong></div>
        <div><span>CHUYỂN ĐỘNG</span><strong>{sample ? `${Math.round(sample.motion * 100)}%` : '—'}</strong></div>
        <div><span>TIN CẬY</span><strong>{sample ? `${Math.round(sample.confidence * 100)}%` : '—'}</strong></div>
        <div><span>THIẾT BỊ</span><strong>{sample?.device || lastSample?.device || 'ESP32 CSI'}</strong></div>
      </div>
      {error && <p className="wifi-error">{error}</p>}
      <div className="wifi-actions">
        {status === 'connected' ? (
          <button type="button" onClick={onDisconnect}>Ngắt kết nối</button>
        ) : (
          <button type="button" disabled={!supported || status === 'connecting'} onClick={onConnect}>
            {status === 'connecting' ? 'Đang kết nối…' : 'Kết nối ESP32'}
          </button>
        )}
        <small>115200 baud · JSON từng dòng</small>
      </div>
    </div>
  );
}
