'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isWifiSampleFresh, type WifiSensingSample } from './wifi-sensing';
import { WifiSensingEngine, type Baseline, type SensingReading, type SensingState } from './wifi-sensing-engine';
import { PacketSequence, SerialLineDecoder, parseWifiProtocolLine, type CsiPacket, type WifiProtocolPacket } from './wifi-sensing-protocol';
import { operatorMessage } from './inference-error.ts';

export type WifiConnectionStatus = 'unsupported' | 'disconnected' | 'connecting' | 'connected' | 'error';
export type WifiSourceMode = 'live' | 'simulation' | 'none';
export type MockScenario = 'empty' | 'entering' | 'standing' | 'walking' | 'sudden' | 'lost';

type SerialPortLike = {
  readable: ReadableStream<Uint8Array> | null;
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
    rssi, device: source === 'live' ? 'ESP32-C6 CSI' : 'SIMULATION', receivedAt: reading.receivedAt,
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

  const updateReading = useCallback((packet: CsiPacket, source: WifiSourceMode) => {
    const now = Date.now();
    setClock(now);
    if (source === 'live' && !engineRef.current.getBaseline() && !engineRef.current.isCalibrating()) {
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
    if (baseline && baseline !== previousBaseline && source === 'live') {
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

  const processPacket = useCallback((packet: WifiProtocolPacket) => {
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
      updateReading(packet, 'live');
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

  const freshSample = useMemo(() => mode === 'live' && metrics.wifiState !== 'connected' ? null
    : isWifiSampleFresh(sample, clock) ? sample : null, [clock, metrics.wifiState, mode, sample]);
  return { status, mode, scenario, sample: freshSample, lastSample, history, metrics, error,
    // From state set in an effect, not navigator: the server render has no
    // navigator, and reading it here made the buttons' disabled attribute differ at hydration.
    supported: status !== 'unsupported', connect: () => connect(false), reconnect: () => connect(true),
    disconnect: stop, startSimulation, changeScenario, calibrate,
    lastPacketAgeMs: metrics.lastPacketAt === null ? null : Math.max(0, clock - metrics.lastPacketAt),
    lastMotionAgeMs: metrics.lastMotionAt === null ? null : Math.max(0, clock - metrics.lastMotionAt) };
}
