'use client';

import { useEffect, useRef } from 'react';

export type RuntimeTelemetryMetrics = Readonly<{
  cameraSource: 'webcam' | 'imou' | 'rtsp' | 'unknown';
  cameraState: 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error' | 'unavailable';
  lastFrameAt: number | null;
  fps: number | null;
  inferenceFps: number | null;
  inferenceLatency: Readonly<{ p50: number; p95: number; samples: number }> | null;
  detectorBackend: 'webgpu' | 'wasm' | 'cpu' | 'unknown';
  modelLoadStatus: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
  modelLoadDurationMs: number | null;
  droppedFrames: number;
  reconnectCount: number;
  rtspFailures: number;
  ffmpegFailures: number;
  alertPipelineLatency: Readonly<{ p50: number; p95: number; samples: number }> | null;
  telegramDeliveryFailures: number;
  appVersion: string | null;
}>;

const SEND_EVERY_MS = 30_000;
const INITIAL_DELAY_MS = 5_000;
const CLIENT_ID_KEY = 'visionai.telemetry.client-id';

function clientId() {
  try {
    const existing = window.sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = crypto.randomUUID().replaceAll('-', '_');
    window.sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    // sessionStorage can be disabled. The value is only a rate-limit/retention
    // key, not an identity or credential, so an in-memory random fallback is fine.
    return crypto.randomUUID().replaceAll('-', '_');
  }
}

/** Best-effort only: every rejection is intentionally swallowed so a telemetry
 * outage can never stop or restart the camera loop. */
export function useRuntimeTelemetry(
  source: 'browser' | 'electron',
  readMetrics: () => RuntimeTelemetryMetrics,
) {
  const sourceRef = useRef(source);
  const readMetricsRef = useRef(readMetrics);

  useEffect(() => {
    sourceRef.current = source;
    readMetricsRef.current = readMetrics;
  }, [source, readMetrics]);

  useEffect(() => {
    const id = clientId();
    let disposed = false;
    let inFlight = false;

    const send = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        await fetch('/api/telemetry', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version: 1,
            clientId: id,
            source: sourceRef.current,
            observedAt: Date.now(),
            metrics: readMetricsRef.current(),
          }),
        });
      } catch {
        // Monitoring stays local when the server is offline.
      } finally {
        inFlight = false;
      }
    };

    const initial = window.setTimeout(() => void send(), INITIAL_DELAY_MS);
    const interval = window.setInterval(() => void send(), SEND_EVERY_MS);
    return () => {
      disposed = true;
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, []);
}
