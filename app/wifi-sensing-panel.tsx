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

import type { MockScenario, PairingState, RemoteDevice, ServerMonitor, WifiConnectionStatus, WifiSourceMode } from './use-wifi-sensing';
import type { MonitorEventKind } from '../lib/wifi-sensing/monitor';
import type { WifiSensingSample } from './wifi-sensing';
import WifiRecognitionTrialPanel from './wifi-recognition-trial-panel';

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
  mode: WifiSourceMode;
  scenario: MockScenario;
  metrics: {
    firmwareVersion: string; protocolVersion: number | null; wifiState: string;
    csiEnabled: boolean; csiPackets: number; packetRate: number; dropped: number;
    parseErrors: number; duplicatePackets: number; rssi: number | null;
    channel: number | null; state: string; calibrationProgress: number;
    motionIntensity: number; signalVariance: number; suddenMotion: boolean;
    amplitudeMean: number | null; amplitudeVariance: number | null;
    busyCalibration: boolean; autoRefinements: number;
  };
  lastPacketAgeMs: number | null;
  /** Time since the last motion counted toward presence; presence holds 2 min after it. */
  lastMotionAgeMs?: number | null;
  history: number[];
  onConnect: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onSimulation: () => void;
  onScenarioChange: (scenario: MockScenario) => void;
  onCalibrate: () => void;
  /** Network mode: the board posts over Wi-Fi; pairing happens once over USB. */
  pairing?: PairingState;
  remoteDevice?: RemoteDevice | null;
  /** Time since the server last heard from that board; computed by the hook's clock. */
  remoteSeenAgeMs?: number | null;
  remoteAvailable?: RemoteDevice | null;
  onPair?: () => void;
  onWatchRemote?: (device: RemoteDevice) => void;
  /** The server's own detection from the boards' posts; it runs with no dashboard open. */
  serverMonitor?: ServerMonitor | null;
  monitorError?: string;
  onChangeMonitor?: (device: string, change: { armed?: boolean; enabled?: boolean; calibrateEmpty?: true }) => void;
  /** Adopts a refused board by the handle it was listed with. */
  onAdoptBoard?: (handle: string) => void;
  /** The hook's clock, for "x ago" texts. */
  now?: number;
}>;

const EVENT_TEXT: Record<MonitorEventKind, string> = {
  calibrated: 'Tự hiệu chuẩn xong',
  presence_start: 'Bắt đầu có người',
  presence_end: 'Hết người (2 phút không chuyển động)',
  motion_start: 'Bắt đầu đợt chuyển động',
  motion_end: 'Hết đợt chuyển động (yên 2 phút)',
  alert: 'CẢNH BÁO canh gác',
};

const clockTime = (at: number) => new Date(at).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
const ago = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)}s trước`
  : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} phút trước` : `${Math.floor(ms / 3_600_000)} giờ trước`;

export default function WifiSensingPanel({
  status,
  statusLabel,
  sample,
  lastSample,
  error,
  supported,
  mode,
  scenario,
  metrics,
  lastPacketAgeMs,
  lastMotionAgeMs = null,
  history,
  onConnect,
  onReconnect,
  onDisconnect,
  onSimulation,
  onScenarioChange,
  onCalibrate,
  pairing = 'idle',
  remoteDevice = null,
  remoteSeenAgeMs = null,
  remoteAvailable = null,
  onPair,
  onWatchRemote,
  serverMonitor = null,
  monitorError = '',
  onChangeMonitor,
  onAdoptBoard,
  now = 0,
}: WifiSensingPanelProps) {
  const seenAgo = remoteSeenAgeMs === null ? 'chưa thấy' : `${Math.round(remoteSeenAgeMs / 1000)}s trước`;
  return (
    <div className={`wifi-panel wifi-${status}`}>
      <div className="wifi-heading">
        <div><p className="eyebrow">CẢM BIẾN BỔ SUNG</p><h2>Wi‑Fi Sensing</h2></div>
        <span>{mode === 'simulation' ? 'SIMULATION' : mode === 'live' && status === 'connected' ? 'LIVE ESP32 · USB'
          : mode === 'remote' && status === 'connected' ? 'LIVE ESP32 · WI‑FI' : statusLabel}</span>
      </div>
      <p className="wifi-copy">CSI từ ESP32‑C6, qua USB hoặc qua Wi‑Fi. &ldquo;Có người&rdquo; nghĩa là có chuyển động trong 2 phút gần nhất; người ngồi bất động hoàn toàn không đo được trực tiếp.</p>
      {serverMonitor && serverMonitor.monitors.length > 0 && (
        <section className="wifi-monitor" aria-label="Giám sát Wi‑Fi trên máy chủ">
          <p className="eyebrow">GIÁM SÁT 24/7 · MÁY CHỦ</p>
          {serverMonitor.monitors.map(m => (
            <div key={m.deviceId} className="wifi-grid">
              <div><span>BOARD</span><strong>{m.deviceId}</strong></div>
              <div><span>TRẠNG THÁI</span><strong>{!m.enabled ? 'Tắt giám sát' : m.state ?? 'Chờ dữ liệu'}</strong></div>
              <div><span>CHUYỂN ĐỘNG GẦN NHẤT</span><strong>{m.lastMotionAt === null || !now ? '—' : ago(Math.max(0, now - m.lastMotionAt))}</strong></div>
              <div><span>CANH GÁC</span><strong>{!m.armed ? 'Tắt' : m.waitingForQuiet ? 'Bật · chờ phòng yên 2 phút' : 'Bật · đang canh'}</strong></div>
              <div><span>MỐC PHÒNG TRỐNG DO BẠN XÁC NHẬN</span><strong>{m.emptyReferenceAt ? clockTime(m.emptyReferenceAt) : 'Chưa có · đang tự ước lượng'}</strong></div>
              {m.calibrationAfter !== null && <p>Rời phòng và giữ phòng trống. Máy chủ bỏ các mẫu cũ, rồi đo mốc phòng trống mới trong 20 giây.</p>}
              {m.fullRateUntil !== null && m.fullRateUntil > now && <p>Đang thử đủ dữ liệu: gửi 4 giây/lần tới {clockTime(m.fullRateUntil)}, không cần bật cảnh báo.</p>}
              {m.alertError && <p className="wifi-error">Cảnh báo chưa gửi được: {m.alertError}</p>}
              {m.busyCalibration && <p className="wifi-error">Máy chủ hiệu chuẩn lúc có người cử động; ngưỡng sẽ tự hạ khi phòng yên.</p>}
              {onChangeMonitor && (
                <div className="wifi-actions">
                  <button type="button" onClick={() => onChangeMonitor(m.deviceId, { armed: !m.armed })}>
                    {m.armed ? 'Tắt canh gác' : 'Bật canh gác (báo Telegram khi có chuyển động)'}
                  </button>
                  <button type="button" onClick={() => onChangeMonitor(m.deviceId, { enabled: !m.enabled })}>
                    {m.enabled ? 'Tắt giám sát 24/7' : 'Bật giám sát 24/7'}
                  </button>
                  <button type="button" disabled={m.armed} onClick={() => onChangeMonitor(m.deviceId, { calibrateEmpty: true })}>
                    Tôi sẽ để phòng trống · hiệu chuẩn máy chủ sau 15 giây
                  </button>
                </div>
              )}
            </div>
          ))}
          {serverMonitor.monitors.filter(m => m.enabled).slice(0, 1).map(m => <WifiRecognitionTrialPanel key={m.deviceId} device={m.deviceId} />)}
          {serverMonitor.events.length > 0 && (
            <ol className="wifi-events">
              {serverMonitor.events.slice(0, 8).map(e => (
                <li key={`${e.deviceId}-${e.id ?? e.at}-${e.kind}`}>{clockTime(e.at)} · {EVENT_TEXT[e.kind] ?? e.kind}</li>
              ))}
            </ol>
          )}
          <small>Máy chủ chạy cùng bộ nhận diện trên dữ liệu board gửi lên (10 giây/lần, 4 giây khi canh gác), kể cả khi không ai mở trang này.</small>
        </section>
      )}
      {serverMonitor && serverMonitor.candidates.length > 0 && (
        <section className="wifi-monitor" aria-label="Board bị máy chủ từ chối">
          <p className="eyebrow">BOARD ĐANG GỬI NHƯNG BỊ TỪ CHỐI</p>
          <p className="wifi-error">Máy chủ không nhận dữ liệu của board dưới đây vì mã ghép nối không còn hợp lệ, nên chưa có nhận diện nào từ nó. Danh tính do board tự khai, chưa xác minh: chỉ nhận nếu đây là board của bạn.</p>
          {serverMonitor.candidates.map(c => (
            <div key={c.handle} className="wifi-grid">
              <div><span>BOARD (TỰ KHAI)</span><strong>{c.deviceId}</strong></div>
              <div><span>FIRMWARE (TỰ KHAI)</span><strong>{c.firmwareVersion ?? '—'}</strong></div>
              <div><span>MÁY CHỦ THẤY LẦN CUỐI</span><strong>{now ? ago(Math.max(0, now - c.lastAt)) : '—'}</strong></div>
              <div><span>LẦN BỊ TỪ CHỐI (MẪU)</span><strong>{c.attempts}</strong></div>
              {c.adoptable && onAdoptBoard ? (
                <div className="wifi-actions">
                  <button type="button" onClick={() => onAdoptBoard(c.handle)}>Nhận board này</button>
                </div>
              ) : (
                <p className="wifi-copy">Mã board này đã có nhưng mật mã không khớp: cắm USB và bấm Ghép nối lại Wi‑Fi.</p>
              )}
            </div>
          ))}
        </section>
      )}
      {monitorError && <p className="wifi-error">{monitorError}</p>}
      <div className="wifi-grid">
        <div><span>TRẠNG THÁI</span><strong>{metrics.state}</strong></div>
        <div><span>HIỆN DIỆN ƯỚC TÍNH</span><strong>{sample ? sample.presence ? 'Có người' : 'Không thấy chuyển động' : '—'}</strong></div>
        <div><span>CHUYỂN ĐỘNG GẦN NHẤT</span><strong>{lastMotionAgeMs === null ? '—' : lastMotionAgeMs < 60_000 ? `${Math.round(lastMotionAgeMs / 1000)}s trước` : `${Math.floor(lastMotionAgeMs / 60_000)} phút ${Math.round((lastMotionAgeMs % 60_000) / 1000)}s trước`}</strong></div>
        <div><span>CHUYỂN ĐỘNG</span><strong>{sample ? `${Math.round(sample.motion * 100)}%` : '—'}</strong></div>
        <div><span>ĐỘ TIN CẬY THỬ NGHIỆM</span><strong>{sample ? `${Math.round(sample.confidence * 100)}%` : '—'}</strong></div>
        <div><span>WI‑FI</span><strong>{metrics.wifiState}</strong></div>
        <div><span>RSSI / KÊNH</span><strong>{metrics.rssi ?? '—'} dBm / {metrics.channel ?? '—'}</strong></div>
        <div><span>CSI</span><strong>{metrics.csiEnabled ? 'Enabled' : '—'} · {metrics.packetRate}/s</strong></div>
        <div><span>GÓI / RƠI</span><strong>{metrics.csiPackets} / {metrics.dropped}</strong></div>
        <div><span>GÓI CUỐI</span><strong>{lastPacketAgeMs === null ? '—' : `${(lastPacketAgeMs / 1000).toFixed(1)}s`}</strong></div>
        <div><span>LỖI PARSE / TRÙNG</span><strong>{metrics.parseErrors} / {metrics.duplicatePackets}</strong></div>
        <div><span>FIRMWARE / PROTOCOL</span><strong>{metrics.firmwareVersion} / {metrics.protocolVersion ?? '—'}</strong></div>
        <div><span>BIẾN THIÊN / CƯỜNG ĐỘ</span><strong>{metrics.signalVariance.toFixed(3)} / {metrics.motionIntensity.toFixed(3)}</strong></div>
        <div><span>BIÊN ĐỘ TB / PHƯƠNG SAI</span><strong>{metrics.amplitudeMean === null ? '—' : metrics.amplitudeMean.toFixed(1)} / {metrics.amplitudeVariance === null ? '—' : metrics.amplitudeVariance.toFixed(1)}</strong></div>
      </div>
      <p className="wifi-copy">Hiệu chuẩn: {Math.round(metrics.calibrationProgress * 100)}%{metrics.autoRefinements ? ` · tự tinh chỉnh ${metrics.autoRefinements} lần` : ''} · {metrics.suddenMotion ? 'Có biến động đột ngột' : 'Không có biến động đột ngột'} · {sample?.device || lastSample?.device || 'ESP32-C6'}</p>
      <div aria-label="Motion score over recent samples" role="img">
        <svg viewBox="0 0 300 60" width="100%" height="60" preserveAspectRatio="none">
          <polyline fill="none" stroke="currentColor" strokeWidth="2"
            points={history.map((value, index) => `${index * 300 / Math.max(1, history.length - 1)},${58 - value * 56}`).join(' ')} />
        </svg>
        <small>Motion score · 60 mẫu gần nhất</small>
      </div>
      {metrics.busyCalibration && <p className="wifi-error">Lúc hiệu chuẩn có chuyển động gần ESP32, nên chuyển động thật có thể bị bỏ sót. Ngưỡng sẽ tự hạ khi có lúc yên; hoặc để yên quanh ESP32 rồi hiệu chuẩn lại.</p>}
      {mode === 'remote' && remoteDevice && <p className="wifi-copy">Nhận qua Wi‑Fi từ board {remoteDevice.id} · board gửi lần cuối {seenAgo}. Khi chưa ai xem, board gửi 10 giây một lần (4 giây khi canh gác; 15 giây nếu tắt giám sát) nên dữ liệu đầu tiên có thể chậm vài giây.</p>}
      {mode === 'live' && pairing === 'paired' && <p className="wifi-copy">Đã ghép nối Wi‑Fi. Có thể rút USB, cắm board vào cục sạc bất kỳ và đặt ở vị trí đo tốt nhất; trang sẽ tự nhận dữ liệu qua Wi‑Fi.</p>}
      {error && <p className="wifi-error">{error}</p>}
      <div className="wifi-actions">
        {status === 'connected' ? (
          <button type="button" onClick={onDisconnect}>Ngắt kết nối</button>
        ) : (
          <button type="button" disabled={!supported || status === 'connecting'} onClick={onConnect}>
            {status === 'connecting' ? 'Đang kết nối…' : 'Kết nối ESP32'}
          </button>
        )}
        {mode !== 'simulation' && <button type="button" disabled={!supported || status === 'connecting'} onClick={onReconnect}>Kết nối lại</button>}
        {mode !== 'simulation' && <button type="button" onClick={onSimulation}>Chạy mô phỏng</button>}
        {status === 'connected' && mode !== 'remote' && <button type="button" onClick={onCalibrate}>Hiệu chuẩn trình duyệt · 20s</button>}
        {mode === 'live' && status === 'connected' && onPair && (
          <button type="button" disabled={pairing === 'pairing'} onClick={onPair}>
            {pairing === 'pairing' ? 'Đang ghép nối…' : pairing === 'paired' ? 'Ghép nối lại Wi‑Fi' : 'Ghép nối Wi‑Fi'}
          </button>
        )}
        {mode !== 'remote' && mode !== 'live' && remoteAvailable && onWatchRemote && (
          <button type="button" onClick={() => onWatchRemote(remoteAvailable)}>Xem qua Wi‑Fi</button>
        )}
        <small>115200 baud · JSON từng dòng</small>
      </div>
      {mode === 'simulation' && <label>Scenario · SIMULATION{' '}
        <select value={scenario} onChange={event => onScenarioChange(event.target.value as MockScenario)}>
          <option value="empty">Empty room</option>
          <option value="entering">Person enters</option>
          <option value="standing">Standing</option>
          <option value="walking">Walking</option>
          <option value="sudden">Sudden motion</option>
          <option value="lost">Signal lost</option>
        </select>
      </label>}
    </div>
  );
}
