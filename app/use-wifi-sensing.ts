'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isWifiSampleFresh, type WifiSensingSample } from './wifi-sensing';
import { WifiSensingEngine, type Baseline, type SensingReading, type SensingState } from './wifi-sensing-engine';
import {
  PacketSequence, SerialLineDecoder, parseWifiProtocolLine, scheduleRemoteBatches, type CsiPacket, type WifiProtocolPacket,
} from './wifi-sensing-protocol';
import { operatorMessage } from './inference-error.ts';
import { singleFlightRefresh } from './single-flight-refresh.ts';
import { withDeadline } from '../lib/alert-delivery.ts';
import type { MonitorEvent, MonitorSnapshot } from '../lib/wifi-sensing/monitor.ts';
import type { Candidate } from '../lib/wifi-sensing/candidates.ts';

export type WifiConnectionStatus = 'unsupported' | 'disconnected' | 'connecting' | 'connected' | 'error';
/** live = USB Web Serial; remote = a paired board posting over Wi-Fi to the server. */
export type WifiSourceMode = 'live' | 'remote' | 'simulation' | 'none';
export type PairingState = 'idle' | 'pairing' | 'paired' | 'error';
export type RemoteDevice = { id: string; lastSeenAt: number | null };
export type MockScenario = 'empty' | 'entering' | 'standing' | 'walking' | 'sudden' | 'lost';
/** What the server concluded from the boards' own posts, with or without this tab. */
export type ServerMonitor = Readonly<{ monitors: MonitorSnapshot[]; events: MonitorEvent[];
  /** Boards that post but are refused; adopting one takes it in without USB. */
  candidates: Candidate[] }>;

type SerialPortLike = {
  readable: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
};
type SerialApiLike = { requestPort(): Promise<SerialPortLike>; getPorts?(): Promise<SerialPortLike[]> };
type Metrics = {
  firmwareVersion: string; protocolVersion: number | null; wifiState: string;
  csiEnabled: boolean; csiPackets: number; packetRate: number; dropped: number;
  parseErrors: number; duplicatePackets: number; rssi: number | null;
  channel: number | null; lastPacketAt: number | null; state: SensingState;
  calibrationProgress: number; motionIntensity: number; signalVariance: number;
  suddenMotion: boolean;
  /** Firmware window features (Arduino firmware 0.2+); null when the firmware does not send them. */
  amplitudeMean: number | null; amplitudeVariance: number | null;
  /** The baseline looks calibrated while something moved; motion will be under-reported. */
  busyCalibration: boolean;
  /** Times a quieter 20 s replaced the baseline automatically. */
  autoRefinements: number;
  /** Wall-clock time of the last motion the engine counted toward presence. */
  lastMotionAt: number | null;
};
const initialMetrics: Metrics = { firmwareVersion: '—', protocolVersion: null, wifiState: 'unknown',
  csiEnabled: false, csiPackets: 0, packetRate: 0, dropped: 0, parseErrors: 0,
  duplicatePackets: 0, rssi: null, channel: null, lastPacketAt: null, state: 'UNCALIBRATED',
  calibrationProgress: 0, motionIntensity: 0, signalVariance: 0, suddenMotion: false,
  amplitudeMean: null, amplitudeVariance: null, busyCalibration: false, autoRefinements: 0, lastMotionAt: null };
// v4: baselines also carry the slow-jitter noise of firmware 0.5+; older entries are ignored and the room must be recalibrated.
const BASELINE_KEY = 'visionai.csi.baseline.v4';
/** A board seen by the server this recently is offered (and auto-selected) over Wi-Fi. */
const REMOTE_RECENT_MS = 120_000;
const REMOTE_POLL_MS = 2_000;
const PAIRING_TIMEOUT_MS = 6_000;
/** The server monitor and the paired-board list are refreshed this often. */
const MONITOR_POLL_MS = 10_000;

function restoreSavedBaseline(engine: WifiSensingEngine) {
  try {
    const saved = localStorage.getItem(BASELINE_KEY);
    if (saved) engine.restoreBaseline(JSON.parse(saved) as Baseline);
  } catch { /* corrupt or unavailable local storage */ }
}

function serialApi(): SerialApiLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { serial?: SerialApiLike }).serial || null;
}

function asSample(reading: SensingReading, rssi: number, source: WifiSourceMode): WifiSensingSample | null {
  if (reading.state === 'UNCALIBRATED' || reading.state === 'CALIBRATING' || reading.state === 'SIGNAL LOST') return null;
  return { presence: reading.presence, motion: reading.motion, confidence: reading.confidence,
    activity: reading.motion >= 0.75 ? 'active' : reading.motion >= 0.25 ? 'motion' : 'still',
    rssi, device: source === 'live' ? 'ESP32-C6 CSI' : source === 'remote' ? 'ESP32-C6 CSI · Wi‑Fi' : 'SIMULATION',
    receivedAt: reading.receivedAt,
    state: reading.state, signalVariance: reading.signalVariance, suddenMotion: reading.suddenMotion };
}

export function useWifiSensing(enabled = true) {
  const portRef = useRef<SerialPortLike | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const readTaskRef = useRef<Promise<void> | null>(null);
  const engineRef = useRef(new WifiSensingEngine());
  const sequenceRef = useRef(new PacketSequence());
  const lineDecoderRef = useRef(new SerialLineDecoder());
  const stoppingRef = useRef(false);
  const baselineLoadedRef = useRef(false);
  const packetWindowRef = useRef<{ at: number; count: number }[]>([]);
  const mockTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mockSeqRef = useRef(0);
  const mockScenarioRef = useRef<MockScenario>('empty');
  const mockTickRef = useRef(0);
  const [status, setStatus] = useState<WifiConnectionStatus>('disconnected');
  const [mode, setMode] = useState<WifiSourceMode>('none');
  const [scenario, setScenario] = useState<MockScenario>('empty');
  const [sample, setSample] = useState<WifiSensingSample | null>(null);
  const [lastSample, setLastSample] = useState<WifiSensingSample | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [metrics, setMetrics] = useState<Metrics>(initialMetrics);
  const [error, setError] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const [pairing, setPairing] = useState<PairingState>('idle');
  const [remoteDevice, setRemoteDevice] = useState<RemoteDevice | null>(null);
  const [remoteDevices, setRemoteDevices] = useState<RemoteDevice[]>([]);
  const pairingAckRef = useRef<((ok: boolean) => void) | null>(null);
  const remoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteCursorRef = useRef(0);
  const remoteLastAtRef = useRef(Number.NEGATIVE_INFINITY);
  const remoteActiveRef = useRef(false);
  const modeRef = useRef<WifiSourceMode>('none');
  useEffect(() => { modeRef.current = mode; }, [mode]);
  const [serverMonitor, setServerMonitor] = useState<ServerMonitor | null>(null);
  const [monitorError, setMonitorError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    const supportCheck = window.setTimeout(() => {
      if (!serialApi()) setStatus('unsupported');
    }, 0);
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      const reading = engineRef.current.getReading(now);
      if (reading?.state === 'SIGNAL LOST') {
        setSample(null);
        setMetrics(old => ({ ...old, state: 'SIGNAL LOST', packetRate: 0 }));
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(supportCheck);
      stoppingRef.current = true;
      if (mockTimerRef.current) clearInterval(mockTimerRef.current);
      void readerRef.current?.cancel().catch(() => undefined);
      void readTaskRef.current?.finally(() => void portRef.current?.close().catch(() => undefined)).catch(() => undefined);
    };
  }, [enabled]);

  const updateReading = useCallback((packet: CsiPacket, source: WifiSourceMode, at = Date.now()) => {
    const now = at;
    const real = source === 'live' || source === 'remote';
    setClock(Date.now());
    if (real && !engineRef.current.getBaseline() && !engineRef.current.isCalibrating()) {
      // Nobody has to press Calibrate: use a saved baseline, otherwise start one.
      // The engine later replaces it with any clearly quieter 20 s it sees.
      if (!baselineLoadedRef.current) {
        restoreSavedBaseline(engineRef.current);
        baselineLoadedRef.current = true;
      }
      if (!engineRef.current.getBaseline()) engineRef.current.startCalibration(now);
    }
    const previousBaseline = engineRef.current.getBaseline();
    const reading = engineRef.current.ingest(packet, now);
    const baseline = engineRef.current.getBaseline();
    // Saved on creation and on every self-refinement, so a reload keeps the quietest baseline.
    if (baseline && baseline !== previousBaseline && real) {
      try { localStorage.setItem(BASELINE_KEY, JSON.stringify(baseline)); } catch { /* storage unavailable */ }
    }
    const next = asSample(reading, packet.rssi, source);
    setSample(next);
    if (next) setLastSample(next);
    setHistory(old => [...old.slice(-59), reading.motion]);
    packetWindowRef.current.push({ at: now, count: packet.windowPackets });
    packetWindowRef.current = packetWindowRef.current.filter(item => now - item.at <= 1000);
    const packetRate = packet.pps ?? packetWindowRef.current.reduce((sum, item) => sum + item.count, 0);
    setMetrics(old => ({ ...old, csiPackets: packet.csiPackets, packetRate, dropped: packet.dropped,
      rssi: packet.rssi, channel: packet.channel, lastPacketAt: now, state: reading.state,
      calibrationProgress: reading.calibrationProgress, motionIntensity: reading.motionIntensity,
      busyCalibration: engineRef.current.calibrationLooksBusy(),
      autoRefinements: engineRef.current.autoRefinements(),
      lastMotionAt: reading.lastMotionAt,
      signalVariance: reading.signalVariance, suddenMotion: reading.suddenMotion,
      amplitudeMean: packet.amplitudeMean ?? null, amplitudeVariance: packet.amplitudeVariance ?? null }));
  }, []);

  const processPacket = useCallback((packet: WifiProtocolPacket, source: 'live' | 'remote' = 'live', at = Date.now()) => {
    if (!sequenceRef.current.accept(packet)) {
      setMetrics(old => ({ ...old, duplicatePackets: old.duplicatePackets + 1 }));
      return;
    }
    if (packet.type === 'hello') {
      engineRef.current.resetSignal();
      restoreSavedBaseline(engineRef.current);
      baselineLoadedRef.current = true;
      setMetrics(old => ({ ...old, firmwareVersion: packet.firmwareVersion,
        protocolVersion: packet.protocolVersion, state: engineRef.current.getBaseline() ? 'READY' : 'UNCALIBRATED' }));
    } else if (packet.type === 'status') {
      // Web Serial usually attaches after boot, so the one-time hello may be missed.
      if (!baselineLoadedRef.current) {
        restoreSavedBaseline(engineRef.current);
        baselineLoadedRef.current = true;
      }
      setMetrics(old => ({ ...old, wifiState: packet.wifi, csiEnabled: packet.csiEnabled,
        firmwareVersion: packet.firmwareVersion, protocolVersion: packet.protocolVersion,
        csiPackets: packet.csiPackets, dropped: packet.dropped, rssi: packet.rssi || null,
        channel: packet.channel || null,
        // The firmware counts every AP frame; the browser only sees aggregated windows.
        packetRate: packet.pps ?? old.packetRate,
        state: old.state === 'UNCALIBRATED' && engineRef.current.getBaseline() ? 'READY' : old.state }));
      if (packet.wifi !== 'connected') setSample(null);
    } else {
      updateReading(packet, source, at);
    }
  }, [updateReading]);

  const readPort = useCallback(async (port: SerialPortLike) => {
    if (!port.readable) throw new Error('Cổng Serial không có luồng dữ liệu.');
    const reader = port.readable.getReader();
    readerRef.current = reader;
    // The port opens mid-stream, so the first line is usually the tail of a
    // line the board started before we listened. It is not corruption.
    let firstLine = true;
    try {
      while (!stoppingRef.current) {
        const { value, done } = await reader.read();
        if (done) break;
        const decoded = lineDecoderRef.current.push(value);
        if (decoded.overflow) setMetrics(old => ({ ...old, parseErrors: old.parseErrors + decoded.overflow }));
        for (const line of decoded.lines) {
          const result = parseWifiProtocolLine(line);
          const truncatedFirstLine = firstLine && result.kind === 'error';
          firstLine = false;
          if (result.kind === 'packet') processPacket(result.packet);
          if (result.kind === 'ignored' && (result.type === 'paired' || result.type === 'pair_error')) {
            pairingAckRef.current?.(result.type === 'paired');
          }
          if (result.kind === 'error' && !truncatedFirstLine) setMetrics(old => ({ ...old, parseErrors: old.parseErrors + 1 }));
        }
      }
    } finally {
      try { reader.releaseLock(); } catch { /* port closed */ }
      if (readerRef.current === reader) readerRef.current = null;
      if (portRef.current === port && !stoppingRef.current) {
        portRef.current = null;
        try { await port.close(); } catch { /* USB unplugged */ }
        engineRef.current.resetSignal();
        setSample(null);
        setStatus('error');
        setError('Mất kết nối ESP32. Cắm lại rồi chọn Kết nối lại.');
      }
    }
  }, [processPacket]);

  const stop = useCallback(async () => {
    stoppingRef.current = true;
    remoteActiveRef.current = false;
    if (remoteTimerRef.current) { clearTimeout(remoteTimerRef.current); remoteTimerRef.current = null; }
    setRemoteDevice(null);
    setPairing('idle');
    if (mockTimerRef.current) { clearInterval(mockTimerRef.current); mockTimerRef.current = null; }
    try { await readerRef.current?.cancel(); } catch { /* already closed */ }
    try { await readTaskRef.current; } catch { /* reported by read loop */ }
    const port = portRef.current;
    portRef.current = null;
    try { await port?.close(); } catch { /* already closed */ }
    readTaskRef.current = null;
    lineDecoderRef.current.reset();
    sequenceRef.current.reset();
    baselineLoadedRef.current = false;
    packetWindowRef.current = [];
    engineRef.current.resetSignal();
    setMode('none');
    setSample(null);
    setLastSample(null);
    setHistory([]);
    setMetrics(initialMetrics);
    setError('');
    setStatus(serialApi() ? 'disconnected' : 'unsupported');
  }, []);

  const connect = useCallback(async (reusePermission = false) => {
    if (!enabled || status === 'connecting') return;
    const api = serialApi();
    if (!api) { setStatus('unsupported'); setError('Web Serial cần Chrome hoặc Edge trong ngữ cảnh HTTPS/localhost.'); return; }
    await stop();
    setStatus('connecting');
    try {
      const granted = reusePermission ? await api.getPorts?.() : undefined;
      const port = granted?.[0] || await api.requestPort();
      await port.open({ baudRate: 115200, bufferSize: 4096 });
      portRef.current = port;
      stoppingRef.current = false;
      setMode('live');
      setStatus('connected');
      const task = readPort(port);
      readTaskRef.current = task;
      void task.catch(reason => {
        if (!stoppingRef.current) {
          setStatus('error');
          setError(operatorMessage(reason, 'Không đọc được dữ liệu ESP32.'));
        }
      });
    } catch (reason) {
      const name = reason instanceof DOMException ? reason.name : '';
      setStatus(name === 'NotFoundError' ? 'disconnected' : 'error');
      setError(name === 'NotFoundError' ? 'Chưa chọn cổng ESP32.'
        : operatorMessage(reason, 'Không mở được cổng. Có thể COM đang được terminal khác sử dụng.'));
    }
  }, [enabled, readPort, status, stop]);

  /** Polls the server for batches a paired board posted, and feeds them to the engine. */
  const startRemote = useCallback(async (device: RemoteDevice) => {
    if (!enabled) return;
    await stop();
    stoppingRef.current = false;
    remoteActiveRef.current = true;
    remoteCursorRef.current = 0;
    remoteLastAtRef.current = Number.NEGATIVE_INFINITY;
    setRemoteDevice(device);
    setMode('remote');
    setStatus('connected');
    const poll = async () => {
      if (!remoteActiveRef.current) return;
      try {
        const response = await fetch(`/api/wifi-sensing/stream?device=${encodeURIComponent(device.id)}&after=${remoteCursorRef.current}`,
          { credentials: 'same-origin', cache: 'no-store' });
        if (response.status === 401) throw new Error('Phiên đăng nhập đã hết hạn.');
        if (response.status === 404) throw new Error('Board này đã bị huỷ ghép nối.');
        if (!response.ok) throw new Error('Máy chủ Wi‑Fi sensing tạm thời không trả lời.');
        const body = await response.json() as { batches: { id: number; receivedAt: number; lines: string[] }[]; lastSeenAt: number | null };
        if (!remoteActiveRef.current) return;
        setRemoteDevice({ id: device.id, lastSeenAt: body.lastSeenAt });
        for (const batch of body.batches) remoteCursorRef.current = Math.max(remoteCursorRef.current, batch.id);
        // Spread the poll over the time it covers, ending now, so the engine's
        // windows see the same spacing the board measured; backlog is skipped.
        for (const { packet, at } of scheduleRemoteBatches(body.batches, body.lastSeenAt, Date.now(), remoteLastAtRef.current)) {
          remoteLastAtRef.current = at;
          processPacket(packet, 'remote', at);
        }
        setError('');
      } catch (reason) {
        setError(operatorMessage(reason, 'Không đọc được dữ liệu Wi‑Fi sensing từ máy chủ.'));
      }
      if (remoteActiveRef.current) remoteTimerRef.current = setTimeout(() => void poll(), REMOTE_POLL_MS);
    };
    void poll();
  }, [enabled, processPacket, stop]);

  const refreshRemoteDevices = useCallback(async () => {
    try {
      const response = await fetch('/api/wifi-sensing/devices', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return [];
      const body = await response.json() as { devices: RemoteDevice[] };
      setRemoteDevices(body.devices);
      return body.devices;
    } catch {
      return [];
    }
  }, []);

  /**
   * Pairs the board on the USB port: the server mints a device token, and it
   * goes straight to the board over Web Serial. It is never displayed or stored here.
   */
  const pairOverUsb = useCallback(async () => {
    const port = portRef.current;
    if (!port?.writable || modeRef.current !== 'live') return;
    setPairing('pairing');
    try {
      const response = await fetch('/api/wifi-sensing/devices', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Máy chủ không tạo được mã ghép nối.');
      const device = await response.json() as { id: string; token: string; ingestUrl: string };
      const acknowledged = new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), PAIRING_TIMEOUT_MS);
        pairingAckRef.current = ok => { clearTimeout(timer); resolve(ok); };
      });
      const writer = port.writable.getWriter();
      try {
        const command = JSON.stringify({ cmd: 'pair', url: device.ingestUrl, device: device.id, token: device.token });
        await writer.write(new TextEncoder().encode(`${command}\n`));
      } finally {
        writer.releaseLock();
      }
      const ok = await acknowledged;
      pairingAckRef.current = null;
      if (!ok) throw new Error('Board không xác nhận ghép nối. Cần firmware 0.6.0 trở lên.');
      setPairing('paired');
      void refreshRemoteDevices();
    } catch (reason) {
      pairingAckRef.current = null;
      setPairing('error');
      setError(operatorMessage(reason, 'Ghép nối Wi‑Fi không thành công.'));
    }
  }, [refreshRemoteDevices]);

  const refreshMonitor = useMemo(() => singleFlightRefresh(async () => {
    try {
      await withDeadline(async (signal) => {
        const response = await fetch('/api/wifi-sensing/monitor', { credentials: 'same-origin', cache: 'no-store', signal });
        if (!response.ok) {
          setMonitorError(response.status === 401 ? 'Phiên đăng nhập đã hết hạn.' : 'Chưa đọc được trạng thái giám sát Wi‑Fi từ máy chủ.');
          return;
        }
        const body = await response.json() as ServerMonitor & { devices: RemoteDevice[] };
        setServerMonitor({ monitors: body.monitors, events: body.events, candidates: body.candidates ?? [] });
        // The board list used to be read once at load, so a board that came
        // online later was never offered for live viewing.
        setRemoteDevices(body.devices);
        setMonitorError('');
      }, 15_000);
    } catch {
      setMonitorError('Chưa đọc được trạng thái giám sát Wi‑Fi từ máy chủ.');
    }
  }), []);

  useEffect(() => {
    if (!enabled) return undefined;
    const pollVisible = () => { if (!document.hidden) void refreshMonitor(); };
    const first = window.setTimeout(pollVisible, 0);
    const timer = window.setInterval(pollVisible, MONITOR_POLL_MS);
    document.addEventListener('visibilitychange', pollVisible);
    return () => {
      window.clearTimeout(first); window.clearInterval(timer);
      document.removeEventListener('visibilitychange', pollVisible);
    };
  }, [enabled, refreshMonitor]);

  /** Arms or disarms a board, or turns its server monitoring on or off. */
  const changeMonitor = useCallback(async (device: string, change: { armed?: boolean; enabled?: boolean; calibrateEmpty?: true }) => {
    try {
      const response = await fetch('/api/wifi-sensing/monitor', {
        method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device, ...change }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || 'Máy chủ không đổi được chế độ giám sát.');
      }
      await refreshMonitor(true);
    } catch (reason) {
      setMonitorError(operatorMessage(reason, 'Máy chủ không đổi được chế độ giám sát.'));
    }
  }, [refreshMonitor]);

  /** Takes in a refused board the owner recognises (lib/wifi-sensing/candidates.ts). */
  const adoptBoard = useCallback(async (handle: string) => {
    try {
      const response = await fetch('/api/wifi-sensing/candidates', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || 'Máy chủ không nhận được board này.');
      }
      setMonitorError('');
      await refreshMonitor();
    } catch (reason) {
      setMonitorError(operatorMessage(reason, 'Máy chủ không nhận được board này.'));
    }
  }, [refreshMonitor]);

  // Without USB, pick up a board that is posting over Wi-Fi.
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const devices = await refreshRemoteDevices();
      const recent = devices.find(d => d.lastSeenAt !== null && Date.now() - d.lastSeenAt <= REMOTE_RECENT_MS);
      if (!cancelled && recent && modeRef.current === 'none') void startRemote(recent);
    }, 500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [enabled, refreshRemoteDevices, startRemote]);

  const startSimulation = useCallback(async () => {
    if (!enabled) return;
    await stop();
    engineRef.current.startCalibration();
    setMode('simulation');
    setStatus('connected');
    setScenario('empty'); mockScenarioRef.current = 'empty'; mockTickRef.current = 0;
    setMetrics({ ...initialMetrics, firmwareVersion: 'SIMULATION', protocolVersion: 1,
      wifiState: 'simulated', csiEnabled: true, state: 'CALIBRATING' });
    mockTimerRef.current = setInterval(() => {
      const scenario = mockScenarioRef.current;
      if (scenario === 'lost') return;
      const tick = ++mockTickRef.current;
      const shift = scenario === 'empty' ? 0 : scenario === 'standing' ? 120 : scenario === 'entering' ? 150
        : scenario === 'walking' ? 220 * Math.sin(tick * 0.8) : 500 * Math.sin(tick * 1.6);
      const amplitude = Array.from({ length: 8 }, (_, i) => Math.max(1,
        Math.round(400 + i * 55 + shift * (1 + i * 0.08) + 5 * Math.sin(tick * 0.23 + i))));
      const packet: CsiPacket = { type: 'csi_features', protocolVersion: 1, seq: ++mockSeqRef.current,
        timeMs: tick * 200, csiPackets: tick * 4, windowPackets: 4, dropped: 0,
        rssi: -52, channel: 6, csiLen: 128, amplitude };
      updateReading(packet, 'simulation');
    }, 200);
  }, [enabled, stop, updateReading]);

  const changeScenario = useCallback((value: MockScenario) => {
    mockScenarioRef.current = value;
    mockTickRef.current = 0;
    setScenario(value);
  }, []);
  const calibrate = useCallback(() => {
    engineRef.current.startCalibration();
    try { localStorage.removeItem(BASELINE_KEY); } catch { /* storage unavailable */ }
    setSample(null);
    setMetrics(old => ({ ...old, state: 'CALIBRATING', calibrationProgress: 0 }));
  }, []);

  const freshSample = useMemo(() => (mode === 'live' || mode === 'remote') && metrics.wifiState !== 'connected' ? null
    : isWifiSampleFresh(sample, clock) ? sample : null, [clock, metrics.wifiState, mode, sample]);
  return { status, mode, scenario, sample: freshSample, lastSample, history, metrics, error,
    // From state set in an effect, not navigator: the server render has no
    // navigator, and reading it here made the buttons' disabled attribute differ at hydration.
    supported: status !== 'unsupported', connect: () => connect(false), reconnect: () => connect(true),
    disconnect: stop, startSimulation, changeScenario, calibrate,
    pairing, pairOverUsb, remoteDevice, startRemote,
    serverMonitor, monitorError, changeMonitor, adoptBoard, now: clock,
    remoteSeenAgeMs: remoteDevice?.lastSeenAt == null ? null : Math.max(0, clock - remoteDevice.lastSeenAt),
    remoteAvailable: remoteDevices.find(d => d.lastSeenAt !== null && clock - d.lastSeenAt <= REMOTE_RECENT_MS) ?? null,
    lastPacketAgeMs: metrics.lastPacketAt === null ? null : Math.max(0, clock - metrics.lastPacketAt),
    lastMotionAgeMs: metrics.lastMotionAt === null ? null : Math.max(0, clock - metrics.lastMotionAt) };
}
