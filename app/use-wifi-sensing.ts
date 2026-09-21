'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  appendBoundedSerialBuffer,
  isWifiSampleFresh,
  parseWifiSensingLine,
  type WifiSensingSample,
} from './wifi-sensing';
import { operatorMessage } from './inference-error.ts';

/** Exported so a presentational panel can type the status it renders without
 * widening it to string. */
export type WifiConnectionStatus = 'unsupported' | 'disconnected' | 'connecting' | 'connected' | 'error';

type SerialPortLike = {
  readable: ReadableStream<Uint8Array> | null;
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
};

type SerialApiLike = {
  requestPort(): Promise<SerialPortLike>;
};

function serialApi(): SerialApiLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { serial?: SerialApiLike }).serial || null;
}

export function useWifiSensing(enabled = true) {
  const portRef = useRef<SerialPortLike | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const stoppingRef = useRef(false);
  const [status, setStatus] = useState<WifiConnectionStatus>('disconnected');
  const [sample, setSample] = useState<WifiSensingSample | null>(null);
  const [error, setError] = useState('');
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return undefined;
    const supportCheck = window.setTimeout(() => {
      if (!serialApi()) setStatus('unsupported');
    }, 0);
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => {
      window.clearTimeout(supportCheck);
      window.clearInterval(timer);
      stoppingRef.current = true;
      void readerRef.current?.cancel().catch(() => undefined);
      void portRef.current?.close().catch(() => undefined);
    };
  }, [enabled]);

  const readPort = useCallback(async (port: SerialPortLike) => {
    if (!port.readable) throw new Error('Cổng Serial không có luồng dữ liệu.');
    const reader = port.readable.getReader();
    readerRef.current = reader;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!stoppingRef.current) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer = appendBoundedSerialBuffer(buffer, decoder.decode(value, { stream: true }));
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const parsed = parseWifiSensingLine(line);
          if (parsed) {
            setSample(parsed);
            setClock(parsed.receivedAt);
          }
        }
      }
    } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
      if (readerRef.current === reader) readerRef.current = null;
      if (!stoppingRef.current && portRef.current === port) {
        portRef.current = null;
        try { await port.close(); } catch { /* device was unplugged */ }
        setSample(null);
        setStatus('error');
        setError('Mất kết nối ESP32 Wi‑Fi Sensing. Hãy cắm lại thiết bị.');
      }
    }
  }, []);

  const connect = useCallback(async () => {
    if (!enabled) return;
    const serial = serialApi();
    if (!serial) {
      setStatus('unsupported');
      setError('Trình duyệt này không hỗ trợ Web Serial. Hãy dùng Chrome, Edge hoặc Cốc Cốc mới.');
      return;
    }
    if (portRef.current || status === 'connecting') return;
    setError('');
    setSample(null);
    setStatus('connecting');
    stoppingRef.current = false;
    try {
      const port = await serial.requestPort();
      await port.open({ baudRate: 115_200, bufferSize: 4_096 });
      portRef.current = port;
      setStatus('connected');
      void readPort(port).catch((readError) => {
        if (!stoppingRef.current) {
          setStatus('error');
          setError(operatorMessage(readError, 'Không đọc được dữ liệu CSI từ ESP32.'));
        }
      });
    } catch (reason) {
      const name = reason instanceof DOMException ? reason.name : '';
      setStatus(name === 'NotFoundError' ? 'disconnected' : 'error');
      setError(name === 'NotFoundError'
        ? 'Bạn chưa chọn thiết bị ESP32.'
        : operatorMessage(reason, 'Không kết nối được ESP32.'));
    }
  }, [enabled, readPort, status]);

  const disconnect = useCallback(async () => {
    stoppingRef.current = true;
    const reader = readerRef.current;
    const port = portRef.current;
    readerRef.current = null;
    portRef.current = null;
    try { await reader?.cancel(); } catch { /* already closed */ }
    try { reader?.releaseLock(); } catch { /* read loop owns the lock */ }
    try { await port?.close(); } catch { /* already closed */ }
    setSample(null);
    setError('');
    setStatus(serialApi() ? 'disconnected' : 'unsupported');
  }, []);

  const freshSample = useMemo(
    () => isWifiSampleFresh(sample, clock) ? sample : null,
    [clock, sample],
  );

  return {
    status,
    sample: freshSample,
    lastSample: sample,
    error,
    supported: status !== 'unsupported',
    connect,
    disconnect,
  };
}
