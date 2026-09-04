'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type * as Ort from 'onnxruntime-web';
import {
  classifyPhoneUse,
  confirmSpatialDetections,
  createModelSession,
  dangerEvidenceKey,
  deduplicatePeople,
  drawDetections,
  filterDangerousDetections,
  filterKnifeDetections,
  freshSpatialDetections,
  hasWebGpu,
  inferCoarsePosture,
  loadManifest,
  loadOrt,
  personsHoldingKnife,
  runModel,
  sameDangerEvidence,
  selectClosePhoneFallback,
  type Detection,
  type ModelKey,
  type ModelManifest,
  type OrtSession,
} from './vision';
import { createPostureStabilizerState, stabilizePostureDetections } from '../lib/ai/posture-stabilizer.ts';
import { createPhoneHoldTrackerState, updatePhoneHoldTracker } from '../lib/ai/phone-hold-tracker.ts';
import {
  desktopBridge,
  playRtspCamera,
  type DesktopCamera,
  type DiscoveredCamera,
  type RtspSession,
} from './desktop-camera';
import {
  analyzeFrameSample,
  cameraQualityMessage,
  CAMERA_QUALITY_CONFIRM_MS,
  CROWD_CONFIRM_MS,
  CROWD_PERSON_THRESHOLD,
  isInferenceRunCurrent,
  VISUAL_MOTION_THRESHOLD,
  updateCameraQualityTimer,
  type FrameQualityReason,
} from './behavior';
import { fuseCameraWithWifi, type WifiSensingSample } from './wifi-sensing';
import { useWifiSensing } from './use-wifi-sensing';
import VideoSearchPanel from './video-search-panel';
import VoiceAiPanel from './voice-ai-panel';
import { buildReviewedDatasetJsonl, updateAlertFeedback } from './alert-feedback';
import type { FeedbackReason, FeedbackVerdict } from '../lib/ai-review/types';
import {
  createIntrusionTrackerState,
  DEFAULT_INTRUSION_ZONE_CONFIG,
  parseIntrusionZoneConfig,
  rectangleToNormalizedPolygon,
  serializeIntrusionZoneConfig,
  updateIntrusionTracks,
  type IntrusionZoneConfig,
  type NormalizedPoint,
} from './spatial-events';

type AlertLevel = 'warning' | 'danger';
type AlertRecord = {
  id: string;
  label: string;
  time: string;
  level: AlertLevel;
  image?: string;
  occurredAt?: string;
  cameraId?: string;
  feedback?: { verdict: FeedbackVerdict; reasons: FeedbackReason[] };
};
type VideoSource = 'webcam' | 'imou' | 'rtsp';
type HlsInstance = { loadSource(url: string): void; attachMedia(media: HTMLMediaElement): void; destroy(): void };
type HlsConstructor = {
  isSupported(): boolean;
  Events: { MANIFEST_PARSED: string; ERROR: string };
  new (config?: Record<string, unknown>): HlsInstance & { on(event: string, listener: (...args: unknown[]) => void): void };
};

declare global {
  interface Window { Hls?: HlsConstructor }
}

const INTRUSION_ZONE_KEY = 'visionai-web-intrusion-zone-v1';
const INCIDENT_REMINDER_MS = 60_000;
const INCIDENT_CLEAR_MS = 2_000;
// Knife detections need more temporal confirmation than most weapon-model
// classes because the standalone knife model was only benchmarked on stock
// photography (Precision 0.668 / Recall 0.596 on a 162-image held-out test
// set — see reports/knife-model-benchmark.md), not real camera footage.
const KNIFE_HOLD_CONFIRM_MS = 1_200;
// Surveillance is worth little if it shows the past, so trade smoothness for
// recency: tolerate a few seconds of drift, then jump back to within one
// segment of the live edge.
const LIVE_EDGE_MAX_DRIFT_S = 6;
const LIVE_EDGE_TARGET_S = 2;
const LIVE_EDGE_CHECK_MS = 2_000;
const monotonicNow = () => performance.now();

let hlsLoader: Promise<HlsConstructor> | null = null;

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLoader) return hlsLoader;
  hlsLoader = new Promise<HlsConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.6.15/dist/hls.min.js';
    script.async = true;
    script.onload = () => {
      if (window.Hls) resolve(window.Hls);
      else {
        hlsLoader = null;
        reject(new Error('Không tải được trình phát HLS.'));
      }
    };
    script.onerror = () => {
      hlsLoader = null;
      reject(new Error('Không tải được trình phát HLS. Kiểm tra kết nối mạng rồi thử lại.'));
    };
    document.head.appendChild(script);
  });
  return hlsLoader;
}

/** hls.js hands back a status code and discards the response body, but the
 * media proxy writes the actual reason into that body - which host was
 * refused, which node never answered. Re-request the same URL on the failure
 * path only, so the operator reads a sentence instead of "502". */
async function proxyFailureReason(proxiedUrl: string) {
  try {
    const response = await fetch(proxiedUrl, {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) return '';
    const payload = await response.json() as { error?: string };
    return payload.error || '';
  } catch {
    // Diagnosis is a bonus; never let it replace the error being reported.
    return '';
  }
}

type ZoneDraft = { left: string; top: string; width: string; height: string };

function draftFromPolygon(polygon: readonly NormalizedPoint[]): ZoneDraft {
  const xs = polygon.map((point) => point.x);
  const ys = polygon.map((point) => point.y);
  const left = Math.min(...xs) * 100;
  const top = Math.min(...ys) * 100;
  return {
    left: String(Number(left.toFixed(1))),
    top: String(Number(top.toFixed(1))),
    width: String(Number(((Math.max(...xs) * 100) - left).toFixed(1))),
    height: String(Number(((Math.max(...ys) * 100) - top).toFixed(1))),
  };
}

function drawIntrusionZone(
  context: CanvasRenderingContext2D,
  polygon: readonly NormalizedPoint[],
  frameWidth: number,
  frameHeight: number,
  active: boolean,
) {
  if (polygon.length < 3) return;
  context.save();
  context.beginPath();
  polygon.forEach((point, index) => {
    const x = point.x * frameWidth;
    const y = point.y * frameHeight;
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.closePath();
  context.fillStyle = active ? 'rgba(255, 63, 98, 0.16)' : 'rgba(255, 190, 76, 0.10)';
  context.fill();
  context.setLineDash([10, 7]);
  context.lineWidth = Math.max(2, frameWidth / 420);
  context.strokeStyle = active ? '#ff4167' : '#ffc454';
  context.stroke();
  context.setLineDash([]);
  context.font = `700 ${Math.max(12, frameWidth / 64)}px system-ui, sans-serif`;
  context.fillStyle = active ? '#ff8ca2' : '#ffd36e';
  context.fillText(
    active ? 'XÂM NHẬP VÙNG CẤM' : 'VÙNG GIÁM SÁT',
    Math.max(8, polygon[0].x * frameWidth + 8),
    Math.max(18, polygon[0].y * frameHeight - 8),
  );
  context.restore();
}

export default function Home() {
  const router = useRouter();
  const wifi = useWifiSensing();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const hlsRef = useRef<HlsInstance | null>(null);
  const liveEdgeTimerRef = useRef<number | null>(null);
  const frameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const resumeCleanupRef = useRef<(() => void) | null>(null);
  const rtspSessionRef = useRef<RtspSession | null>(null);
  const sessionsRef = useRef<Partial<Record<ModelKey, OrtSession>>>({});
  const modelLoadFailedRef = useRef<Partial<Record<ModelKey, boolean>>>({});
  const manifestRef = useRef<ModelManifest | null>(null);
  const ortRef = useRef<typeof Ort | null>(null);
  const runningRef = useRef(false);
  const startingRef = useRef(false);
  const loopTimerRef = useRef<number | null>(null);
  const runGenerationRef = useRef(0);
  const cycleRef = useRef(0);
  const cachedPostureRef = useRef<Detection[]>([]);
  const postureStabilizerRef = useRef(createPostureStabilizerState());
  const phoneHoldTrackerRef = useRef(createPhoneHoldTrackerState());
  const cachedFallbackRef = useRef<Detection[]>([]);
  const cachedWeaponRef = useRef<Detection[]>([]);
  const previousFallbackRef = useRef<Detection[]>([]);
  const previousWeaponRef = useRef<Detection[]>([]);
  const fallbackScanAtRef = useRef(0);
  const weaponScanAtRef = useRef(0);
  const cachedKnifeRef = useRef<Detection[]>([]);
  const previousKnifeRef = useRef<Detection[]>([]);
  const knifeScanAtRef = useRef(0);
  const qualityCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const qualityGrayRef = useRef<Uint8Array | null>(null);
  const visualMotionRef = useRef(0);
  const lastFrameStartedRef = useRef(0);
  const backendRef = useRef('Chưa khởi động');
  const wifiSampleRef = useRef<WifiSensingSample | null>(null);
  const intrusionTrackerRef = useRef(createIntrusionTrackerState());
  const zoneConfigRef = useRef<IntrusionZoneConfig>(DEFAULT_INTRUSION_ZONE_CONFIG);
  const temporalRef = useRef({
    phoneSince: 0,
    knifeHoldSince: 0,
    dangerSince: 0,
    dangerKey: '',
    dangerEvidence: [] as Detection[],
    dangerGeneration: 0,
    knifeHoldEvidence: [] as Detection[],
    knifeHoldGeneration: 0,
    knifeLastAlertAt: 0,
    activeKnifeIncident: '',
    activeDangerIncident: '',
    cameraSince: 0,
    cameraReason: 'ok' as FrameQualityReason,
    crowdSince: 0,
    safeSince: 0,
    lastAlertAt: 0,
    activeIncident: '',
  });

  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('Model chỉ tải khi bạn bật camera');
  const [backend, setBackend] = useState('Chưa khởi động');
  const [loadedModels, setLoadedModels] = useState(0);
  const [fps, setFps] = useState(0);
  const [phoneState, setPhoneState] = useState('Chưa quét');
  const [postureState, setPostureState] = useState('Chưa quét');
  const [dangerState, setDangerState] = useState('An toàn');
  const [knifeState, setKnifeState] = useState('Không phát hiện');
  const [cameraQualityState, setCameraQualityState] = useState('Chưa quét');
  const [headline, setHeadline] = useState('Sẵn sàng giám sát');
  const [detail, setDetail] = useState('Bật camera để nhận diện ngay trên thiết bị của bạn.');
  const [level, setLevel] = useState<'idle' | 'safe' | 'warning' | 'danger'>('idle');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AlertRecord[]>([]);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [videoSource, setVideoSource] = useState<VideoSource>('webcam');
  // Only the desktop build can reach RTSP, so the option appears only there.
  const [isDesktop, setIsDesktop] = useState(false);
  const [rtspCameras, setRtspCameras] = useState<DesktopCamera[]>([]);
  const [selectedRtspId, setSelectedRtspId] = useState('');
  const [rtspDraft, setRtspDraft] = useState({ name: '', url: '', transcode: false });
  const [rtspError, setRtspError] = useState('');
  const [cameraAction, setCameraAction] = useState('');
  const [onvifCameras, setOnvifCameras] = useState<DiscoveredCamera[]>([]);
  const [onvifDraft, setOnvifDraft] = useState({ discoveryId: '', name: '', username: '', password: '', transcode: false });
  const [zoneConfig, setZoneConfig] = useState<IntrusionZoneConfig>(DEFAULT_INTRUSION_ZONE_CONFIG);
  const [zoneDraft, setZoneDraft] = useState<ZoneDraft>(() => draftFromPolygon(DEFAULT_INTRUSION_ZONE_CONFIG.polygon));
  const [zoneError, setZoneError] = useState('');
  const [intrusionState, setIntrusionState] = useState('Đã tắt');
  const [evidencePreview, setEvidencePreview] = useState<AlertRecord | null>(null);
  // Boxes drawn on the current cycle, kept around only so a confirmed alert can
  // snapshot "what the AI just saw" instead of a bare frame with no context.
  const overlayDetectionsRef = useRef<Detection[]>([]);
  const historyMutationRef = useRef(0);
  const historyPersistenceRef = useRef<Promise<void>>(Promise.resolve());

  function persistHistory(operation: () => Promise<unknown>) {
    historyPersistenceRef.current = historyPersistenceRef.current.then(operation).then(
      () => undefined,
      () => undefined,
    );
  }

  useEffect(() => {
    const restoreTimer = window.setTimeout(() => {
      const restoreRevision = historyMutationRef.current;
      void fetch('/api/alerts?limit=50', { cache: 'no-store', credentials: 'same-origin' })
        .then(async (response) => response.ok ? response.json() as Promise<{ alerts?: AlertRecord[] }> : null)
        .then((payload) => {
          if (historyMutationRef.current === restoreRevision) {
            setHistory(Array.isArray(payload?.alerts) ? payload.alerts : []);
          }
        })
        .catch(() => {
          if (historyMutationRef.current === restoreRevision) setHistory([]);
        });
      const restoredZone = parseIntrusionZoneConfig(localStorage.getItem(INTRUSION_ZONE_KEY));
      zoneConfigRef.current = restoredZone.config;
      setZoneConfig(restoredZone.config);
      setZoneDraft(draftFromPolygon(restoredZone.config.polygon));
      setIntrusionState(restoredZone.config.enabled ? 'Đang chờ người vào vùng' : 'Đã tắt');
      if (!restoredZone.valid) setZoneError(`${restoredZone.error} Chức năng đã được tắt an toàn.`);
    }, 0);
    return () => {
      window.clearTimeout(restoreTimer);
      runningRef.current = false;
      startingRef.current = false;
      runGenerationRef.current += 1;
      if (loopTimerRef.current !== null) window.clearTimeout(loopTimerRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      // Inlined rather than calling releaseStream(), which the hook lint would
      // want in the dependency array of this mount-once effect.
      if (liveEdgeTimerRef.current !== null) window.clearInterval(liveEdgeTimerRef.current);
      resumeCleanupRef.current?.();
      hlsRef.current?.destroy();
      void rtspSessionRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    wifiSampleRef.current = wifi.sample;
  }, [wifi.sample]);

  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.enumerateDevices) return;
    const refresh = () => void refreshCameras();
    refresh();
    mediaDevices.addEventListener?.('devicechange', refresh);
    return () => mediaDevices.removeEventListener?.('devicechange', refresh);
  }, []);

  useEffect(() => {
    let active = true;
    const validateSession = async () => {
      try {
        const response = await fetch('/api/auth/session', {
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'manual',
        });
        if (!active || response.status !== 401) return;
        runningRef.current = false;
        startingRef.current = false;
        runGenerationRef.current += 1;
        if (loopTimerRef.current !== null) window.clearTimeout(loopTimerRef.current);
        streamRef.current?.getTracks().forEach((track) => track.stop());
        window.location.replace('/login?expired=1');
      } catch {
        // A temporary network interruption must not stop on-device monitoring.
      }
    };
    const heartbeat = window.setInterval(() => void validateSession(), 60_000);
    return () => {
      active = false;
      window.clearInterval(heartbeat);
    };
  }, []);

  async function refreshCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((item) => item.kind === 'videoinput');
      setCameras(devices);
      setSelectedCameraId((current) => (
        current && devices.some((device) => device.deviceId === current)
          ? current
          : devices[0]?.deviceId || ''
      ));
    } catch {
      // Some browsers reject enumeration until camera permission is granted.
    }
  }

  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge) return;
    let active = true;
    void bridge.listCameras().then((list) => {
      if (!active) return;
      setIsDesktop(true);
      setRtspCameras(list);
      setSelectedRtspId((current) => (
        current && list.some((item) => item.id === current) ? current : list[0]?.id || ''
      ));
    }).catch(() => {
      if (active) setRtspError('Không đọc được danh sách camera đã lưu.');
    });
    return () => { active = false; };
  }, []);

  function applyDesktopCameras(saved: DesktopCamera[]) {
    setRtspCameras(saved);
    setSelectedRtspId((current) => (
      current && saved.some((item) => item.id === current) ? current : saved[0]?.id || ''
    ));
  }

  async function addRtspCamera() {
    const bridge = desktopBridge();
    if (!bridge) return;
    const url = rtspDraft.url.trim();
    if (!/^rtsps?:\/\/.+/i.test(url)) {
      setRtspError('Địa chỉ phải bắt đầu bằng rtsp:// hoặc rtsps://');
      return;
    }
    setCameraAction('Đang kiểm tra luồng RTSP…');
    try {
      const saved = await bridge.addCamera({
        name: rtspDraft.name.trim(),
        url,
        source: 'rtsp',
        transcode: rtspDraft.transcode,
      });
      applyDesktopCameras(saved);
      setRtspDraft({ name: '', url: '', transcode: false });
      setRtspError('');
    } catch (reason) {
      setRtspError(reason instanceof Error ? reason.message : 'Không thêm được camera.');
    } finally {
      setCameraAction('');
    }
  }

  async function removeRtspCamera(id: string) {
    const bridge = desktopBridge();
    if (!bridge) return;
    try {
      applyDesktopCameras(await bridge.deleteCamera(id));
      setRtspError('');
    } catch (reason) {
      setRtspError(reason instanceof Error ? reason.message : 'Không xóa được camera.');
    }
  }

  async function scanOnvif() {
    const bridge = desktopBridge();
    if (!bridge) return;
    setCameraAction('Đang quét ONVIF trong mạng LAN (khoảng 5 giây)…');
    setRtspError('');
    try {
      const found = await bridge.discoverOnvif();
      setOnvifCameras(found);
      setOnvifDraft((current) => ({ ...current, discoveryId: found[0]?.id || '' }));
      if (!found.length) setRtspError('Không thấy camera ONVIF. Kiểm tra camera và máy tính đang cùng mạng LAN, ONVIF đã bật.');
    } catch (reason) {
      setRtspError(reason instanceof Error ? reason.message : 'Không quét được camera ONVIF.');
    } finally {
      setCameraAction('');
    }
  }

  async function addOnvifCamera() {
    const bridge = desktopBridge();
    if (!bridge || !onvifDraft.discoveryId) return;
    setCameraAction('Đang đăng nhập ONVIF và kiểm tra luồng…');
    setRtspError('');
    try {
      const saved = await bridge.addOnvifCamera(onvifDraft);
      applyDesktopCameras(saved);
      setOnvifDraft({ discoveryId: '', name: '', username: '', password: '', transcode: false });
      setOnvifCameras([]);
    } catch (reason) {
      setRtspError(reason instanceof Error ? reason.message : 'Không thêm được camera ONVIF.');
    } finally {
      setCameraAction('');
    }
  }

  async function testSavedCamera(id: string) {
    const bridge = desktopBridge();
    if (!bridge) return;
    setCameraAction('Đang kiểm tra camera…');
    try {
      const result = await bridge.testCamera(id);
      setRtspError(result.ok
        ? `Kết nối tốt · ${result.codec?.toUpperCase() || 'codec chưa xác định'}${result.needsTranscode ? ' · cần chuyển mã' : ''}`
        : result.error || 'Không kết nối được camera.');
    } catch (reason) {
      setRtspError(reason instanceof Error ? reason.message : 'Không kiểm tra được camera.');
    } finally {
      setCameraAction('');
    }
  }

  // Snapshots are downsized and re-encoded as JPEG so persisted alert evidence
  // remains bounded; a small thumbnail is enough to recognize the scene.
  const EVIDENCE_MAX_WIDTH = 480;

  /** Draws the raw camera frame plus the AI boxes that triggered this alert
   * into a small offscreen canvas, so the saved evidence shows exactly what
   * the detector saw - not a bare frame with no context. Returns undefined if
   * no frame has been captured yet (for example, an intrusion event that
   * fires before the first inference cycle finishes). */
  function captureEvidenceImage(): string | undefined {
    const source = frameCanvasRef.current;
    if (!source || !source.width || !source.height) return undefined;
    const scale = Math.min(1, EVIDENCE_MAX_WIDTH / source.width);
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const snapshot = document.createElement('canvas');
    snapshot.width = width;
    snapshot.height = height;
    const context = snapshot.getContext('2d');
    if (!context) return undefined;
    context.drawImage(source, 0, 0, width, height);
    drawDetections(context, overlayDetectionsRef.current.map((item) => ({
      ...item,
      x1: item.x1 * scale, y1: item.y1 * scale, x2: item.x2 * scale, y2: item.y2 * scale,
    })));
    try {
      return snapshot.toDataURL('image/jpeg', 0.72);
    } catch {
      // toDataURL throws on a tainted canvas (a cross-origin video frame);
      // losing the thumbnail must never break the alert itself.
      return undefined;
    }
  }

  function saveAlert(label: string, alertLevel: AlertLevel) {
    const image = captureEvidenceImage();
    const occurredAt = new Date().toISOString();
    const activeRtspCamera = videoSource === 'rtsp' ? rtspCameras.find((camera) => camera.id === selectedRtspId) : undefined;
    const activeWebcam = videoSource !== 'rtsp' ? cameras.find((camera) => camera.deviceId === selectedCameraId) : undefined;
    const cameraId = activeRtspCamera?.id || (videoSource === 'imou' ? 'imou' : activeWebcam?.deviceId || 'default');
    const cameraName = activeRtspCamera?.name || (videoSource === 'imou' ? 'Imou Cloud' : activeWebcam?.label || 'Camera mặc định');
    const item: AlertRecord = {
      id: crypto.randomUUID(),
      label,
      level: alertLevel,
      image,
      occurredAt,
      cameraId,
      time: new Intl.DateTimeFormat('vi-VN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        day: '2-digit', month: '2-digit', year: 'numeric',
      }).format(new Date()),
    };
    historyMutationRef.current += 1;
    setHistory((previous) => [item, ...previous].slice(0, 50));
    persistHistory(() => fetch('/api/alerts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: item.id,
        label: item.label,
        level: item.level,
        time: item.time,
        occurred_at: item.occurredAt,
        camera_id: item.cameraId,
        image: item.image,
      }),
    }));
    void fetch('/api/video-events/ingest', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        camera_id: cameraId,
        camera_name: cameraName,
        object_type: /người/i.test(label) ? 'person' : 'event',
        label,
        attributes: { level: alertLevel },
        zone: /vùng/i.test(label) ? 'Vùng giám sát' : '',
        confidence: 0,
        occurred_at: occurredAt,
        snapshot: image,
      }),
    }).catch(() => {
      // Search indexing is optional and must never interrupt local monitoring.
    });
    if (alertLevel === 'danger') {
      void fetch('/api/alerts/notify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label, level: alertLevel, time: item.time, image }),
      }).catch(() => {
        // A failed push notification must never interrupt on-device monitoring.
      });
    }
  }

  function persistZoneConfig(next: IntrusionZoneConfig) {
    try {
      const serialized = serializeIntrusionZoneConfig(next);
      localStorage.setItem(INTRUSION_ZONE_KEY, serialized);
      zoneConfigRef.current = next;
      setZoneConfig(next);
      setZoneDraft(draftFromPolygon(next.polygon));
      setZoneError('');
      intrusionTrackerRef.current = createIntrusionTrackerState();
      setIntrusionState(next.enabled ? 'Đang chờ người vào vùng' : 'Đã tắt');
    } catch (reason) {
      setZoneError(reason instanceof Error ? reason.message : 'Không thể lưu vùng giám sát.');
    }
  }

  function toggleIntrusionZone() {
    persistZoneConfig({ ...zoneConfigRef.current, enabled: !zoneConfigRef.current.enabled });
  }

  function saveIntrusionZone() {
    const rawValues = [zoneDraft.left, zoneDraft.top, zoneDraft.width, zoneDraft.height];
    if (rawValues.some((value) => !value.trim())) {
      setZoneError('Hãy nhập đủ vị trí trái, trên, chiều rộng và chiều cao.');
      return;
    }
    const checked = rectangleToNormalizedPolygon(...rawValues.map(Number) as [number, number, number, number]);
    if (!checked.valid) {
      setZoneError(checked.error);
      return;
    }
    persistZoneConfig({
      version: 1,
      enabled: zoneConfigRef.current.enabled,
      polygon: checked.polygon,
    });
  }

  async function ensureRuntime() {
    if (!ortRef.current) ortRef.current = await loadOrt();
    if (!manifestRef.current) manifestRef.current = await loadManifest();
    return { ort: ortRef.current, manifest: manifestRef.current };
  }

  async function ensureModel(key: ModelKey, label: string, preferWebGpu: boolean) {
    if (sessionsRef.current[key]) return;
    const { ort, manifest } = await ensureRuntime();
    const reusable = (Object.entries(sessionsRef.current) as Array<[ModelKey, OrtSession | undefined]>)
      .find(([loadedKey, session]) => session && manifest[loadedKey].url === manifest[key].url)?.[1];
    if (reusable) {
      sessionsRef.current[key] = reusable;
      setLoadedModels(Object.keys(sessionsRef.current).length);
      return;
    }
    setLoadingText(`Đang tải ${label}…`);
    const loaded = await createModelSession(ort, manifest[key], preferWebGpu);
    sessionsRef.current[key] = loaded.session;
    const resolvedBackend = backendRef.current === 'CPU' || loaded.backend === 'CPU'
      ? 'CPU'
      : loaded.backend;
    backendRef.current = resolvedBackend;
    setBackend(resolvedBackend);
    setLoadedModels(Object.keys(sessionsRef.current).length);
  }

  async function loadOptionalModels(preferWebGpu: boolean) {
    const failed: string[] = [];
    for (const [key, label] of [
      ['weapon', 'model vũ khí và hành vi'],
      ['phoneFallback', 'model điện thoại cận cảnh'],
      ['knife', 'model dao'],
    ] as const) {
      try {
        await ensureModel(key, label, preferWebGpu);
        modelLoadFailedRef.current[key] = false;
      } catch (reason) {
        console.error(reason);
        failed.push(label);
        modelLoadFailedRef.current[key] = true;
      }
    }
    setLoadingText(failed.length
      ? `Model chính vẫn chạy · Chưa tải được: ${failed.join(', ')}`
      : 'Đã tải đủ 5 model · Sẵn sàng nhận diện');
  }

  function resetDetectionState() {
    cycleRef.current = 0;
    cachedPostureRef.current = [];
    postureStabilizerRef.current = createPostureStabilizerState();
    phoneHoldTrackerRef.current = createPhoneHoldTrackerState();
    cachedFallbackRef.current = [];
    cachedWeaponRef.current = [];
    previousFallbackRef.current = [];
    previousWeaponRef.current = [];
    fallbackScanAtRef.current = 0;
    weaponScanAtRef.current = 0;
    cachedKnifeRef.current = [];
    previousKnifeRef.current = [];
    knifeScanAtRef.current = 0;
    qualityGrayRef.current = null;
    visualMotionRef.current = 0;
    lastFrameStartedRef.current = 0;
    overlayDetectionsRef.current = [];
    intrusionTrackerRef.current = createIntrusionTrackerState();
    setIntrusionState(zoneConfigRef.current.enabled ? 'Đang chờ người vào vùng' : 'Đã tắt');
    temporalRef.current = {
      phoneSince: 0,
      knifeHoldSince: 0,
      dangerSince: 0,
      dangerKey: '',
      dangerEvidence: [] as Detection[],
      dangerGeneration: 0,
      knifeHoldEvidence: [] as Detection[],
      knifeHoldGeneration: 0,
      knifeLastAlertAt: 0,
      activeKnifeIncident: '',
      activeDangerIncident: '',
      cameraSince: 0,
      cameraReason: 'ok',
      crowdSince: 0,
      safeSince: 0,
      lastAlertAt: 0,
      activeIncident: '',
    };
  }

  /** Chromium pauses video-only media as soon as it decides nobody is looking,
   * and a hidden tab is enough. Nothing is broken when that happens, so resume
   * rather than surface it - but throttle, because if the browser is going to
   * re-pause immediately we must not spin against it. */
  function keepPlaying(video: HTMLVideoElement, generation: number) {
    resumeCleanupRef.current?.();
    let lastAttempt = 0;
    const resume = () => {
      if (generation !== runGenerationRef.current || !video.paused) return;
      if (document.visibilityState !== 'visible') return;
      const now = monotonicNow();
      if (now - lastAttempt < 1_000) return;
      lastAttempt = now;
      void video.play().catch(() => {});
    };
    video.addEventListener('pause', resume);
    document.addEventListener('visibilitychange', resume);
    resumeCleanupRef.current = () => {
      video.removeEventListener('pause', resume);
      document.removeEventListener('visibilitychange', resume);
      resumeCleanupRef.current = null;
    };
  }

  /** Tear down whichever remote source is attached. Both kinds are released
   * together because every caller is a teardown path that cannot know, or
   * care, which one the last session happened to use. */
  function releaseStream() {
    if (liveEdgeTimerRef.current !== null) window.clearInterval(liveEdgeTimerRef.current);
    liveEdgeTimerRef.current = null;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const rtsp = rtspSessionRef.current;
    rtspSessionRef.current = null;
    // Killing FFmpeg is fire-and-forget: the main process owns the child, and
    // waiting here would stall a teardown that must stay synchronous.
    void rtsp?.stop();
  }

  /** hls.js only nudges playback rate while it is already near the live edge.
   * Once the tab has stalled long enough to fall further behind than that, the
   * gap is permanent: the player keeps decoding old segments and the operator
   * watches a scene that ended half a minute ago. Re-seeking to the newest
   * buffered moment is the only way back, so poll for the drift and jump. */
  function startLiveEdgeWatchdog(video: HTMLVideoElement) {
    if (liveEdgeTimerRef.current !== null) window.clearInterval(liveEdgeTimerRef.current);
    liveEdgeTimerRef.current = window.setInterval(() => {
      if (video.seeking || video.readyState < 2 || video.paused) return;
      const buffered = video.buffered;
      if (!buffered.length) return;
      const edge = buffered.end(buffered.length - 1);
      if (edge - video.currentTime <= LIVE_EDGE_MAX_DRIFT_S) return;
      video.currentTime = Math.max(edge - LIVE_EDGE_TARGET_S, buffered.start(0));
    }, LIVE_EDGE_CHECK_MS);
  }

  function stopCamera(updateUi = true) {
    runningRef.current = false;
    startingRef.current = false;
    runGenerationRef.current += 1;
    if (loopTimerRef.current !== null) window.clearTimeout(loopTimerRef.current);
    loopTimerRef.current = null;
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    resumeCleanupRef.current?.();
    releaseStream();
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    resetDetectionState();
    setLoading(false);
    if (updateUi) {
      setRunning(false);
      setHeadline('Đã dừng camera');
      setDetail('Nhấn Bật camera khi bạn muốn tiếp tục giám sát.');
      setLevel('idle');
    }
  }

  async function startCamera() {
    if (runningRef.current || startingRef.current) return;
    const generation = ++runGenerationRef.current;
    startingRef.current = true;
    setError('');
    setLoading(true);
    setHeadline('Đang chuẩn bị hệ thống');
    setDetail(videoSource === 'imou'
      ? 'Đang kết nối luồng Imou Cloud và tải model vào trình duyệt.'
      : videoSource === 'rtsp'
        ? 'Đang kết nối trực tiếp tới camera qua RTSP và tải model.'
        : 'Camera và model được khởi tạo ngay trên trình duyệt.');
    let stream: MediaStream | null = null;
    try {
      resetDetectionState();
      const video = videoRef.current;
      if (!video) throw new Error('Không khởi tạo được vùng camera.');
      if (videoSource === 'webcam') {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Trình duyệt không hỗ trợ camera.');
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 1280 }, height: { ideal: 720 },
              ...(selectedCameraId ? { deviceId: { exact: selectedCameraId } } : { facingMode: 'user' }),
            },
            audio: false,
          });
        } catch (reason) {
          if (generation !== runGenerationRef.current) return;
          const retryDefault = selectedCameraId && reason instanceof DOMException
            && ['NotFoundError', 'OverconstrainedError'].includes(reason.name);
          if (!retryDefault) throw reason;
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
          });
        }
      } else if (videoSource === 'rtsp') {
        if (!selectedRtspId) throw new Error('Chưa chọn camera RTSP. Hãy thêm một camera trước.');
        video.muted = true;
        // No proxy, no segments, no playlist: FFmpeg in the main process reads
        // the camera and the fragments land straight in the media buffer.
        rtspSessionRef.current = await playRtspCamera(video, selectedRtspId);
      } else {
        const response = await fetch('/api/imou/live', { cache: 'no-store', credentials: 'same-origin' });
        const payload = await response.json() as { hlsUrl?: string; error?: string };
        if (!response.ok || !payload.hlsUrl) throw new Error(payload.error || 'Không lấy được luồng Imou Cloud.');
        video.crossOrigin = 'anonymous';
        video.muted = true;
        const Hls = await loadHls();
        if (Hls.isSupported()) {
          const player = new Hls({
            enableWorker: true,
            // Imou serves plain HLS with no #EXT-X-PART, so lowLatencyMode has
            // nothing to act on and only adds bookkeeping. Latency comes from
            // how many whole segments the player insists on holding back.
            //
            // Two attempts at trimming these numbers down both backfired on
            // the real Imou Cloud feed. First a 4s maxBufferLength froze
            // playback outright (Imou's relay segments run longer than that,
            // so hls.js could never satisfy its own buffer target). Then a
            // 6s/6s buffer with a more aggressive live-edge watchdog (4s
            // drift trigger, 1.5s poll) avoided the freeze but made the
            // stream visibly choppy: the tighter buffer left less slack to
            // absorb Imou's own relay jitter, and the watchdog was jumping
            // video.currentTime often enough to be a visible stutter on its
            // own. Restored to the values from the original latency pass
            // (bd4229c), which are the last configuration confirmed smooth
            // by the user. If latency needs to come down again, that has to
            // happen on the RTSP path (electron/rtsp.ts), not by squeezing
            // hls.js buffers further - Imou Cloud's own relay segments are
            // the actual floor here.
            lowLatencyMode: false,
            liveSyncDurationCount: 2,
            liveMaxLatencyDurationCount: 6,
            // Anything above 1 lets the player quietly consume the backlog
            // instead of carrying it forever; 1.5x stays imperceptible.
            maxLiveSyncPlaybackRate: 1.5,
            maxBufferLength: 8,
            backBufferLength: 10,
          });
          hlsRef.current = player;
          player.loadSource(payload.hlsUrl);
          player.attachMedia(video);
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error('Imou Cloud mất quá lâu để trả video.')), 20_000);
            player.on(Hls.Events.MANIFEST_PARSED, () => { window.clearTimeout(timeout); resolve(); });
            player.on(Hls.Events.ERROR, (_event, data) => {
              const issue = data as { fatal?: boolean; details?: string; response?: { code?: number } };
              if (!issue.fatal) return;
              window.clearTimeout(timeout);
              const suffix = [issue.details, issue.response?.code].filter(Boolean).join(' / ');
              const fallback = `Không phát được luồng Imou Cloud${suffix ? ` (${suffix})` : ''}.`;
              void proxyFailureReason(payload.hlsUrl as string)
                .then((reason) => reject(new Error(reason || fallback)));
            });
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = payload.hlsUrl;
        } else {
          throw new Error('Trình duyệt không hỗ trợ phát luồng Imou.');
        }
        startLiveEdgeWatchdog(video);
      }
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream();
        return;
      }
      if (stream) {
        streamRef.current = stream;
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (streamRef.current !== stream) return;
          stopCamera(false);
          setRunning(false);
          setHeadline('Camera đã bị ngắt kết nối');
          setDetail('Hãy cắm lại camera, chọn đúng nguồn rồi bật lại.');
          setLevel('warning');
          setError('Mất kết nối với camera đang sử dụng.');
        }, { once: true });
        const activeCameraId = stream.getVideoTracks()[0]?.getSettings().deviceId;
        if (activeCameraId) setSelectedCameraId(activeCameraId);
        void refreshCameras();
        video.srcObject = stream;
      }
      keepPlaying(video, generation);
      try {
        await video.play();
      } catch (reason) {
        // An AbortError here is the browser's power management talking, not a
        // broken stream. Tearing the session down over it would strand the
        // operator on an error screen for a stream that is fine; the resume
        // listener above will start it as soon as the tab is looked at.
        if (!(reason instanceof Error) || reason.name !== 'AbortError') throw reason;
        console.warn('Trình duyệt tạm dừng video để tiết kiệm điện.', reason);
      }
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream();
        return;
      }

      const preferWebGpu = hasWebGpu();
      await ensureModel('phone', 'model nhận diện người và điện thoại', preferWebGpu);
      await ensureModel('posture', 'bộ phân loại tư thế', preferWebGpu);
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream();
        return;
      }

      runningRef.current = true;
      startingRef.current = false;
      setRunning(true);
      setLoading(false);
      setHeadline('Đang giám sát trực tiếp');
      setDetail(videoSource === 'imou'
        ? 'Luồng đi qua Imou Cloud; AI nhận diện chạy trên thiết bị này.'
        : 'Luồng camera và AI nhận diện đều chạy cục bộ trên thiết bị này.');
      setLevel('safe');
      void loadOptionalModels(preferWebGpu);
      void inferenceLoop(video, generation);
    } catch (reason) {
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream();
        return;
      }
      stopCamera(false);
      const message = reason instanceof Error ? reason.message : 'Không thể mở camera hoặc tải model.';
      setError(message.includes('Permission') || message.includes('NotAllowed')
        ? 'Bạn chưa cho phép sử dụng camera. Hãy mở quyền camera trên thanh địa chỉ rồi thử lại.'
        : message);
      setHeadline('Không thể khởi động');
      setDetail('Kiểm tra quyền camera và kết nối mạng rồi thử lại.');
      setLevel('danger');
      setLoading(false);
    }
  }

  async function inferenceLoop(video: HTMLVideoElement, generation: number) {
    if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
    const started = monotonicNow();
    if (lastFrameStartedRef.current) {
      setFps(Number((1000 / Math.max(started - lastFrameStartedRef.current, 1)).toFixed(1)));
    }
    lastFrameStartedRef.current = started;
    try {
      const canvas = canvasRef.current;
      const ort = ortRef.current;
      const manifest = manifestRef.current;
      const phoneSession = sessionsRef.current.phone;
      const postureSession = sessionsRef.current.posture;
      if (!canvas || !ort || !manifest || !phoneSession || !postureSession || video.readyState < 2) {
        loopTimerRef.current = window.setTimeout(() => void inferenceLoop(video, generation), 250);
        return;
      }

      const frameWidth = Math.min(960, video.videoWidth || 960);
      const frameHeight = Math.round(frameWidth * (video.videoHeight || 540) / (video.videoWidth || 960));
      if (canvas.width !== frameWidth || canvas.height !== frameHeight) {
        canvas.width = frameWidth;
        canvas.height = frameHeight;
      }
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Không khởi tạo được vùng vẽ camera.');

      // The <video> element paints itself on the compositor thread, so the
      // operator keeps seeing full-rate motion no matter how long a cycle
      // takes. The visible canvas therefore carries only the boxes, and the
      // models read from a separate off-screen frame. Copying the video into
      // the visible canvas would have pinned the picture to the model's rate.
      const frameCanvas = frameCanvasRef.current || document.createElement('canvas');
      frameCanvasRef.current = frameCanvas;
      if (frameCanvas.width !== frameWidth || frameCanvas.height !== frameHeight) {
        frameCanvas.width = frameWidth;
        frameCanvas.height = frameHeight;
      }
      const frameContext = frameCanvas.getContext('2d', { willReadFrequently: true });
      if (!frameContext) throw new Error('Không khởi tạo được vùng vẽ camera.');
      frameContext.drawImage(video, 0, 0, frameWidth, frameHeight);
      cycleRef.current += 1;

      const qualityCanvas = qualityCanvasRef.current || document.createElement('canvas');
      qualityCanvasRef.current = qualityCanvas;
      qualityCanvas.width = 64;
      qualityCanvas.height = 36;
      const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true });
      // frameCanvas already holds this frame, and sampling it avoids a second
      // decode-to-canvas copy of the full video texture every cycle.
      qualityContext?.drawImage(frameCanvas, 0, 0, qualityCanvas.width, qualityCanvas.height);
      const sampledPixels = qualityContext?.getImageData(0, 0, qualityCanvas.width, qualityCanvas.height).data;
      const frameAnalysis = sampledPixels
        ? analyzeFrameSample(sampledPixels, qualityCanvas.width, qualityCanvas.height, qualityGrayRef.current)
        : null;
      if (frameAnalysis) {
        qualityGrayRef.current = frameAnalysis.grayscale;
        visualMotionRef.current = Math.max(frameAnalysis.motion, visualMotionRef.current * 0.62);
      }
      const frameNow = monotonicNow();
      const qualityTimer = updateCameraQualityTimer(
        temporalRef.current.cameraReason,
        temporalRef.current.cameraSince,
        frameAnalysis?.compromised ? frameAnalysis.reason : 'ok',
        frameNow,
      );
      temporalRef.current.cameraReason = qualityTimer.reason;
      temporalRef.current.cameraSince = qualityTimer.since;
      const cameraQualityConfirmed = Boolean(
        frameAnalysis?.compromised
          && frameNow - temporalRef.current.cameraSince >= CAMERA_QUALITY_CONFIRM_MS,
      );
      setCameraQualityState(frameAnalysis?.compromised
        ? `${cameraQualityConfirmed ? 'Không đạt' : 'Đang kiểm tra'} · ${cameraQualityMessage(frameAnalysis.reason)}`
        : frameAnalysis ? `Tốt · độ sáng ${Math.round(frameAnalysis.brightness / 2.55)}%` : 'Không đọc được');

      // Một frame tối/lóa/đồng nhất không được phép đóng góp bằng chứng hành vi,
      // kể cả trong 2,5 giây đang xác nhận lỗi camera. Nếu tiếp tục inference ở đây,
      // nhiễu của chính frame hỏng có thể tạo cảnh báo giả trước khi banner camera bật.
      if (frameAnalysis?.compromised) {
        cachedFallbackRef.current = [];
        previousFallbackRef.current = [];
        fallbackScanAtRef.current = 0;
        cachedWeaponRef.current = [];
        previousWeaponRef.current = [];
        weaponScanAtRef.current = 0;
        cachedKnifeRef.current = [];
        previousKnifeRef.current = [];
        knifeScanAtRef.current = 0;
        temporalRef.current.phoneSince = 0;
        temporalRef.current.dangerSince = 0;
        temporalRef.current.dangerKey = '';
        temporalRef.current.dangerEvidence = [];
        temporalRef.current.knifeHoldSince = 0;
        temporalRef.current.knifeHoldEvidence = [];
        temporalRef.current.activeKnifeIncident = '';
        temporalRef.current.activeDangerIncident = '';
        temporalRef.current.crowdSince = 0;
        temporalRef.current.safeSince = 0;
        intrusionTrackerRef.current = createIntrusionTrackerState();
        setIntrusionState(zoneConfigRef.current.enabled ? 'Tạm dừng · ảnh không đủ chất lượng' : 'Đã tắt');
        setPhoneState('Tạm dừng · ảnh không đủ chất lượng');
        setPostureState('Tạm dừng · ảnh không đủ chất lượng');
        setDangerState('Không đánh giá');
        setKnifeState('Không đánh giá');
        setHeadline(cameraQualityConfirmed
          ? 'Cảnh báo: camera không đủ chất lượng'
          : 'Đang xác minh chất lượng camera');
        setDetail(cameraQualityMessage(frameAnalysis.reason));
        setLevel('warning');
        if (cameraQualityConfirmed && (
          temporalRef.current.activeIncident !== 'camera-quality'
          || frameNow - temporalRef.current.lastAlertAt >= INCIDENT_REMINDER_MS
        )) {
          temporalRef.current.activeIncident = 'camera-quality';
          temporalRef.current.lastAlertAt = frameNow;
          saveAlert('Cảnh báo camera bị che, quá tối hoặc lóa sáng', 'warning');
        }
        context.clearRect(0, 0, frameWidth, frameHeight);
        if (zoneConfigRef.current.enabled) {
          drawIntrusionZone(context, zoneConfigRef.current.polygon, frameWidth, frameHeight, false);
        }
        if (isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
          loopTimerRef.current = window.setTimeout(() => void inferenceLoop(video, generation), 160);
        }
        return;
      }

      const phoneDetections = await runModel(
        ort, phoneSession, manifest.phone, frameCanvas, frameWidth, frameHeight, 'phone', new Set([67]),
      );
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;

      let postureScanned = false;
      if (cycleRef.current % 2 === 1 || cachedPostureRef.current.length === 0) {
        const postureRaw = await runModel(
          ort, postureSession, manifest.posture, frameCanvas, frameWidth, frameHeight, 'posture', new Set([0]),
        );
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        const deduped = deduplicatePeople(
          inferCoarsePosture(postureRaw, 2.3, { width: frameWidth, height: frameHeight }),
        );
        // Per-track majority-vote smoothing (reports/behavior-accuracy-audit-20260904.md
        // item #1): a single occluded/ambiguous frame can no longer flip a
        // person's reported posture on its own; a track needs 3 consistent
        // observations before its confirmed label changes. Falls back to the
        // raw single-frame label for a brand-new track (no history yet) so a
        // person who just entered frame is never reported posture-less.
        const stabilized = stabilizePostureDetections(postureStabilizerRef.current, deduped, monotonicNow());
        postureStabilizerRef.current = stabilized.state;
        cachedPostureRef.current = stabilized.people;
        postureScanned = true;
      }

      if (!phoneDetections.length && sessionsRef.current.phoneFallback && cycleRef.current % 2 === 0) {
        const fallbackRaw = await runModel(
          ort, sessionsRef.current.phoneFallback, manifest.phoneFallback,
          frameCanvas, frameWidth, frameHeight, 'phoneFallback', new Set([0, 67]),
        );
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        const selected = selectClosePhoneFallback(fallbackRaw, frameWidth, frameHeight);
        cachedFallbackRef.current = confirmSpatialDetections(previousFallbackRef.current, selected);
        previousFallbackRef.current = selected;
        fallbackScanAtRef.current = monotonicNow();
      } else if (phoneDetections.length) {
        cachedFallbackRef.current = [];
        previousFallbackRef.current = [];
        fallbackScanAtRef.current = 0;
      } else if (!freshSpatialDetections(
        previousFallbackRef.current,
        fallbackScanAtRef.current,
        monotonicNow(),
        1_200,
      ).length) {
        cachedFallbackRef.current = [];
        previousFallbackRef.current = [];
        fallbackScanAtRef.current = 0;
      }

      const freshFallback = freshSpatialDetections(
        cachedFallbackRef.current,
        fallbackScanAtRef.current,
        monotonicNow(),
        1_200,
      );
      if (freshFallback.length !== cachedFallbackRef.current.length) cachedFallbackRef.current = freshFallback;
      const phones = phoneDetections.length ? phoneDetections : freshFallback;
      const people = cachedPostureRef.current;
      const shouldScanWeapon = sessionsRef.current.weapon
        && (cycleRef.current % 3 === 0 || previousWeaponRef.current.length > 0);
      if (shouldScanWeapon && sessionsRef.current.weapon) {
        const weaponRaw = await runModel(
          ort, sessionsRef.current.weapon, manifest.weapon,
          frameCanvas, frameWidth, frameHeight, 'weapon', new Set([0, 1, 2, 3, 5, 6, 7, 8]),
        );
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        const candidates = filterDangerousDetections(weaponRaw, phones, people);
        cachedWeaponRef.current = confirmSpatialDetections(previousWeaponRef.current, candidates, 0.22);
        previousWeaponRef.current = candidates;
        weaponScanAtRef.current = monotonicNow();
      } else if (!freshSpatialDetections(
        previousWeaponRef.current,
        weaponScanAtRef.current,
        monotonicNow(),
        1_500,
      ).length) {
        cachedWeaponRef.current = [];
        previousWeaponRef.current = [];
        weaponScanAtRef.current = 0;
      }

      // --- Standalone knife detector (public/models/knife/model.onnx) ---
      // Deliberately independent of the weapon-model scan above: see
      // app/vision.ts's "Standalone knife-only detector" comment block and
      // reports/security-behavior-callpath-audit.md for why the weapon
      // model's "Dao" class has never been reachable in production. This
      // path uses its own session, its own cadence/cache, and — critically —
      // does not reuse the weapon model's classId scheme, so it cannot be
      // silently misclassified by the requiredMs lookup below.
      const shouldScanKnife = sessionsRef.current.knife
        && (cycleRef.current % 3 === 0 || previousKnifeRef.current.length > 0);
      if (shouldScanKnife && sessionsRef.current.knife) {
        const knifeRaw = await runModel(
          ort, sessionsRef.current.knife, manifest.knife,
          frameCanvas, frameWidth, frameHeight, 'knife',
        );
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        const candidates = filterKnifeDetections(knifeRaw);
        cachedKnifeRef.current = confirmSpatialDetections(previousKnifeRef.current, candidates, 0.22);
        previousKnifeRef.current = candidates;
        knifeScanAtRef.current = monotonicNow();
      } else if (!freshSpatialDetections(
        previousKnifeRef.current,
        knifeScanAtRef.current,
        monotonicNow(),
        1_500,
      ).length) {
        cachedKnifeRef.current = [];
        previousKnifeRef.current = [];
        knifeScanAtRef.current = 0;
      }

      const decisionNow = monotonicNow();
      const freshWeapons = freshSpatialDetections(
        cachedWeaponRef.current,
        weaponScanAtRef.current,
        decisionNow,
        1_500,
      );
      if (freshWeapons.length !== cachedWeaponRef.current.length) cachedWeaponRef.current = freshWeapons;
      const freshKnives = freshSpatialDetections(
        cachedKnifeRef.current,
        knifeScanAtRef.current,
        decisionNow,
        1_500,
      );
      if (freshKnives.length !== cachedKnifeRef.current.length) cachedKnifeRef.current = freshKnives;
      const phoneUse = classifyPhoneUse(phones, people);
      const bestPosture = [...people].sort((a, b) => b.score - a.score)[0];
      const wifiFusion = fuseCameraWithWifi(people.length, wifiSampleRef.current);
      const actionMotionConfirmed = wifiFusion.highMotion || visualMotionRef.current >= VISUAL_MOTION_THRESHOLD;
      const motionPending = freshWeapons.filter(
        (item) => [5, 6, 7].includes(item.classId) && !actionMotionConfirmed,
      );
      const dangerous = freshWeapons.filter(
        (item) => ![5, 6, 7].includes(item.classId) || actionMotionConfirmed,
      );
      // Two DISTINCT claims, never conflated (see Phase 5 requirement /
      // personsHoldingKnife() doc comment in app/vision.ts):
      //  - knifeHolders: a detected knife AND a detected person are close
      //    together in the same frame ("person holding knife" candidate).
      //  - knifeOnlyDetections: a knife was detected with no nearby person
      //    at all ("knife visible in frame", e.g. left on a table/counter).
      const knifeHolders = personsHoldingKnife(freshKnives, people);
      const heldKnifeSet = new Set(knifeHolders.map((holder) => holder.knife));
      const knifeOnlyDetections = freshKnives.filter((item) => !heldKnifeSet.has(item));
      let intrusionTrackIds: readonly number[] = [];
      if (zoneConfigRef.current.enabled) {
        const intrusionUpdate = updateIntrusionTracks(
          intrusionTrackerRef.current,
          postureScanned ? people : [],
          zoneConfigRef.current.polygon,
          frameWidth,
          frameHeight,
          decisionNow,
        );
        intrusionTrackerRef.current = intrusionUpdate.state;
        intrusionTrackIds = intrusionUpdate.activeTrackIds;
        setIntrusionState(intrusionTrackIds.length
          ? `${intrusionTrackIds.length} người trong vùng`
          : 'Đang giám sát · chưa có xâm nhập');
        intrusionUpdate.events.forEach((event) => {
          saveAlert(`Xâm nhập vùng giám sát · người #${event.trackId}`, 'warning');
        });
      } else {
        intrusionTrackerRef.current = createIntrusionTrackerState();
        setIntrusionState('Đã tắt');
      }
      if (people.length >= CROWD_PERSON_THRESHOLD) temporalRef.current.crowdSince ||= decisionNow;
      else temporalRef.current.crowdSince = 0;
      const crowdConfirmed = Boolean(
        temporalRef.current.crowdSince
          && decisionNow - temporalRef.current.crowdSince >= CROWD_CONFIRM_MS,
      );

      const phoneContext = phoneUse.sitting ? 'Ngồi cầm' : phoneUse.standing ? 'Đứng cầm' : phoneUse.held ? 'Đang cầm · chưa rõ tư thế' : '';
      setPhoneState(phoneContext ? `${phoneContext} · ${phones.length} thiết bị` : phones.length ? `Nhìn thấy · ${phones.length} thiết bị` : 'Không phát hiện');
      setPostureState(bestPosture
        ? `${bestPosture.label} · ${Math.round(bestPosture.score * 100)}%`
        : wifiFusion.cameraBlindSpot && wifiSampleRef.current
          ? `Có người ngoài khung · CSI ${Math.round(wifiSampleRef.current.confidence * 100)}%`
          : 'Không thấy người');
      setDangerState(dangerous.length
        ? dangerous.map((item) => item.label).join(', ')
        : motionPending.length ? `Chờ xác nhận chuyển động: ${motionPending.map((item) => item.label).join(', ')}`
          : 'Không phát hiện');
      // Knife state is reported separately from the (dead) weapon model's
      // danger state so the UI cannot make it look like the same detector.
      // See app/vision.ts personsHoldingKnife() doc comment for why these
      // two concepts (knife-in-frame vs person-holding-knife) are kept apart.
      setKnifeState(!sessionsRef.current.knife && modelLoadFailedRef.current.knife
        ? 'Không khả dụng · model chưa tải được'
        : knifeHolders.length
          ? `Người đang cầm dao · ${knifeHolders.length} trường hợp`
          : knifeOnlyDetections.length
            ? `Phát hiện dao trong khung hình · ${knifeOnlyDetections.length} vật thể · chưa gắn với người`
            : 'Không phát hiện');

      // Knife-holder confirmation is evaluated as its OWN independent
      // pipeline (own identity-keyed evidence + own alert dedupe), exactly
      // parallel to the weapon-model `dangerous` pipeline below — NOT nested
      // inside it. Previously this branch's `else` wrapped the entire
      // `dangerous` block, which meant a confirmed/pending knife-holder
      // candidate silently suppressed gun/violence alerts. That was a real
      // regression, fixed here by computing both independently and only
      // choosing display priority afterwards.
      const knifeHoldKey = dangerEvidenceKey(knifeHolders.map((holder) => holder.knife));
      const sameKnifeHoldObjects = knifeHoldKey !== ''
        && sameDangerEvidence(temporalRef.current.knifeHoldEvidence, knifeHolders.map((holder) => holder.knife));
      if (knifeHolders.length) {
        if (!sameKnifeHoldObjects) {
          temporalRef.current.knifeHoldSince = decisionNow;
          temporalRef.current.knifeHoldGeneration += 1;
        }
        temporalRef.current.knifeHoldEvidence = knifeHolders.map((holder) => holder.knife);
      } else {
        temporalRef.current.knifeHoldSince = 0;
        temporalRef.current.knifeHoldEvidence = [];
      }
      const knifeConfirmed = knifeHolders.length > 0
        && temporalRef.current.knifeHoldSince > 0
        && decisionNow - temporalRef.current.knifeHoldSince >= KNIFE_HOLD_CONFIRM_MS;
      const knifeIncidentKey = `knife-holder:${knifeHoldKey}:${temporalRef.current.knifeHoldGeneration}`;
      if (knifeHolders.length) temporalRef.current.safeSince = 0;
      if (knifeConfirmed && (
        temporalRef.current.activeKnifeIncident !== knifeIncidentKey
        || decisionNow - temporalRef.current.knifeLastAlertAt >= INCIDENT_REMINDER_MS
      )) {
        temporalRef.current.knifeLastAlertAt = decisionNow;
        temporalRef.current.activeKnifeIncident = knifeIncidentKey;
        temporalRef.current.activeIncident = knifeIncidentKey;
        saveAlert('Nguy hiểm: người đang cầm dao', 'danger');
      }
      if (!knifeHolders.length) temporalRef.current.activeKnifeIncident = '';

      if (dangerous.length) {
        temporalRef.current.safeSince = 0;
        const label = [...new Set(dangerous.map((item) => item.label))].sort().join(' · ');
        const temporalKey = dangerEvidenceKey(dangerous);
        const sameObjects = temporalRef.current.dangerKey === temporalKey
          && sameDangerEvidence(temporalRef.current.dangerEvidence, dangerous);
        if (!sameObjects) {
          temporalRef.current.dangerKey = temporalKey;
          temporalRef.current.dangerSince = decisionNow;
          temporalRef.current.dangerGeneration += 1;
        }
        temporalRef.current.dangerEvidence = dangerous;
        const requiredMs = Math.max(...dangerous.map((item) => (
          [5, 6, 7].includes(item.classId) ? (wifiFusion.highMotion ? 850 : 1_200)
            : item.classId === 0 ? 1_800
              : [1, 2].includes(item.classId) ? 650
                // Knife (3) is the class most prone to a single-frame false
                // positive on an elongated close-up object (bottle, pen,
                // phone), so it gets more temporal confirmation than the
                // generic 500ms floor used for other classes.
                : item.classId === 3 ? 1_100
                  : 500
        )));
        const dangerConfirmed = decisionNow - temporalRef.current.dangerSince >= requiredMs;
        const incidentKey = `danger:${temporalKey}:${temporalRef.current.dangerGeneration}`;
        if (dangerConfirmed && (
          temporalRef.current.activeDangerIncident !== incidentKey
          || decisionNow - temporalRef.current.lastAlertAt >= INCIDENT_REMINDER_MS
        )) {
          temporalRef.current.lastAlertAt = decisionNow;
          temporalRef.current.activeDangerIncident = incidentKey;
          temporalRef.current.activeIncident = incidentKey;
          saveAlert(`Nguy hiểm: ${label}`, 'danger');
        }
        // Display priority: a confirmed knife-holder is the most severe,
        // unambiguous claim, so it wins the headline even when the
        // (independently alerting) weapon model also fired this frame.
        if (!knifeConfirmed) {
          setHeadline(dangerConfirmed ? `NGUY HIỂM: ${label}` : `Đang xác minh: ${label}`);
          setDetail(dangerConfirmed
            ? wifiFusion.highMotion ? 'Camera và Wi‑Fi sensing cùng xác nhận chuyển động mạnh.' : 'Phát hiện đã duy trì đủ thời gian xác nhận.'
            : 'Hệ thống đang đối chiếu qua nhiều khung hình để giảm báo nhầm.');
          setLevel(dangerConfirmed ? 'danger' : 'warning');
        }
      } else {
        temporalRef.current.dangerSince = 0;
        temporalRef.current.dangerKey = '';
        temporalRef.current.dangerEvidence = [];
        temporalRef.current.activeDangerIncident = '';
        if (!knifeConfirmed && !knifeHolders.length) {
        if (intrusionTrackIds.length) {
          temporalRef.current.safeSince = 0;
          temporalRef.current.phoneSince = 0;
          const intrusionKey = `intrusion:${intrusionTrackIds.join(',')}`;
          temporalRef.current.activeIncident = intrusionKey;
          setHeadline(`Cảnh báo: ${intrusionTrackIds.length} người trong vùng cấm`);
          setDetail('Điểm chân người đã nằm trong vùng giám sát đủ thời gian xác nhận.');
          setLevel('warning');
        } else if (phoneUse.sitting) {
          temporalRef.current.safeSince = 0;
          // Per-track confirmation (reports/behavior-accuracy-audit-20260904.md
          // item #2): key the confirmation window on the specific sitting
          // person's stabilized posture track, so a different person
          // momentarily holding a phone elsewhere in frame cannot reset or
          // fast-forward this person's own timer.
          const sittingOwner = phoneUse.owners.find((owner) => owner.person.classId === 0);
          const phoneHold = updatePhoneHoldTracker(
            phoneHoldTrackerRef.current,
            sittingOwner?.person.trackId ?? null,
            decisionNow,
            1500,
          );
          phoneHoldTrackerRef.current = phoneHold.state;
          const confirmed = phoneHold.confirmed;
          setHeadline(confirmed ? 'Cảnh báo: ngồi cầm điện thoại' : 'Đang xác minh ngồi cầm điện thoại');
          setDetail(confirmed ? 'Điện thoại đã được ghép với đúng người đang ngồi.' : 'Đang kiểm tra liên tục để tránh nhận nhầm vật thể hoặc người bên cạnh.');
          setLevel(confirmed ? 'warning' : 'safe');
          if (confirmed && (
            temporalRef.current.activeIncident !== 'sitting-phone'
            || decisionNow - temporalRef.current.lastAlertAt >= INCIDENT_REMINDER_MS
          )) {
            temporalRef.current.lastAlertAt = decisionNow;
            temporalRef.current.activeIncident = 'sitting-phone';
            saveAlert('Cảnh báo ngồi cầm điện thoại', 'warning');
          }
        } else if (crowdConfirmed) {
          temporalRef.current.safeSince = 0;
          temporalRef.current.phoneSince = 0;
          setHeadline(`Cảnh báo: phát hiện ít nhất ${people.length} người`);
          setDetail(`Mật độ người trong khung hình vượt ngưỡng ${CROWD_PERSON_THRESHOLD} và đã duy trì đủ thời gian xác nhận.`);
          setLevel('warning');
          if (temporalRef.current.activeIncident !== 'crowd'
              || decisionNow - temporalRef.current.lastAlertAt >= INCIDENT_REMINDER_MS) {
            temporalRef.current.activeIncident = 'crowd';
            temporalRef.current.lastAlertAt = decisionNow;
            saveAlert(`Cảnh báo đông người: ít nhất ${people.length} người`, 'warning');
          }
        } else {
          temporalRef.current.phoneSince = 0;
          if (motionPending.length) {
            setHeadline('Phát hiện hành động · chưa đủ bằng chứng chuyển động');
            setDetail('Model ảnh đã thấy ứng viên nhưng camera/CSI chưa xác nhận chuyển động; hệ thống không tạo cảnh báo.');
          } else
          if (phoneUse.standing) {
            setHeadline('Đứng cầm điện thoại · không cảnh báo');
            setDetail('Theo quy tắc hiện tại, chỉ ngồi cầm điện thoại mới được ghi nhận là hành vi cần cảnh báo.');
          } else if (phoneUse.unknown) {
            setHeadline('Phát hiện cầm điện thoại · chưa rõ tư thế');
            setDetail('Hệ thống chưa đủ căn cứ để kết luận hành vi xấu nên không tạo cảnh báo.');
          } else if (wifiFusion.cameraBlindSpot) {
            setHeadline('Wi‑Fi Sensing: có người ngoài khung hình');
            setDetail('CSI xác nhận có người nhưng camera chưa nhìn thấy; hệ thống không tự kết luận hành vi nguy hiểm.');
          } else {
            setHeadline(phones.length ? 'Nhìn thấy điện thoại · chưa xác định đang cầm' : 'Ổn định · không phát hiện hành vi xấu');
            setDetail(phones.length ? 'Vật thể chưa nằm trong vùng tay hoặc thân người.' : 'Hệ thống vẫn đang quét tư thế, điện thoại và hành vi nguy hiểm.');
          }
          setLevel('safe');
          temporalRef.current.safeSince ||= decisionNow;
          if (decisionNow - temporalRef.current.safeSince >= INCIDENT_CLEAR_MS) {
            temporalRef.current.activeIncident = '';
          }
        }
        }
      }
      // Knife-holder headline/level takes final display priority over
      // everything computed above (weapon danger, intrusion, phone, crowd,
      // safe) — it is evaluated last specifically so it can override without
      // having prevented any of those other pipelines' own alerting/timers
      // from running this frame.
      if (knifeHolders.length) {
        setHeadline(knifeConfirmed ? 'NGUY HIỂM: Người đang cầm dao' : 'Đang xác minh: người cầm dao');
        setDetail(knifeConfirmed
          ? 'Model dao (đã huấn luyện, chưa kiểm chứng trên camera thật) phát hiện dao gần người liên tục đủ thời gian xác nhận.'
          : 'Hệ thống đang đối chiếu qua nhiều khung hình để giảm báo nhầm.');
        setLevel(knifeConfirmed ? 'danger' : 'warning');
      }

      context.clearRect(0, 0, frameWidth, frameHeight);
      overlayDetectionsRef.current = [...people, ...phones, ...dangerous, ...freshKnives];
      drawDetections(context, overlayDetectionsRef.current);
      if (zoneConfigRef.current.enabled) {
        drawIntrusionZone(
          context,
          zoneConfigRef.current.polygon,
          frameWidth,
          frameHeight,
          intrusionTrackIds.length > 0,
        );
      }
      const delay = backendRef.current === 'CPU' ? 350 : 90;
      if (isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
        loopTimerRef.current = window.setTimeout(() => void inferenceLoop(video, generation), delay);
      }
    } catch (reason) {
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
      console.error(reason);
      setError(reason instanceof Error ? reason.message : 'Có lỗi khi xử lý khung hình.');
      if (isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
        loopTimerRef.current = window.setTimeout(() => void inferenceLoop(video, generation), 900);
      }
    }
  }

  function clearHistory() {
    historyMutationRef.current += 1;
    setHistory([]);
    persistHistory(() => fetch('/api/alerts', { method: 'DELETE', credentials: 'same-origin' }));
  }

  function reviewAlert(item: AlertRecord, verdict: FeedbackVerdict, reasons: FeedbackReason[] = []) {
    const updated = updateAlertFeedback(item, verdict, reasons) as AlertRecord;
    historyMutationRef.current += 1;
    setHistory((previous) => previous.map((entry) => entry.id === item.id ? updated : entry));
    setEvidencePreview(updated);
    persistHistory(() => fetch(`/api/alerts/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdict, reasons }),
    }));
  }

  function exportReviewedDataset() {
    const content = buildReviewedDatasetJsonl(history);
    if (!content) return;
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `visionai-reviewed-${new Date().toISOString().slice(0, 10)}.jsonl`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function logout() {
    stopCamera();
    try {
      await wifi.disconnect();
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      router.replace('/login');
      router.refresh();
    }
  }

  const wifiStatusLabel = wifi.status === 'connected'
    ? wifi.sample ? 'ĐANG HỢP NHẤT' : wifi.lastSample ? 'MẤT DỮ LIỆU' : 'CHỜ DỮ LIỆU CSI'
    : wifi.status === 'connecting' ? 'ĐANG KẾT NỐI'
      : wifi.status === 'unsupported' ? 'KHÔNG HỖ TRỢ'
        : wifi.status === 'error' ? 'MẤT KẾT NỐI'
          : 'CHƯA KẾT NỐI';
  const wifiStateLabel = wifi.sample
    ? `${wifi.sample.presence ? 'Có người' : 'Không có người'} · ${Math.round(wifi.sample.confidence * 100)}%`
    : wifi.status === 'connected'
      ? wifi.lastSample ? 'Mẫu CSI đã hết hạn' : 'Đang chờ ESP32 gửi dữ liệu'
      : wifiStatusLabel;

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand-mark">V</div>
        <div>
          <h1>Vision<span>AI</span></h1>
          <p>Nhận diện hành vi trực tiếp trên web và ứng dụng Windows</p>
        </div>
        <div className="privacy-chip">● Miễn phí · Xử lý riêng tư</div>
        <button type="button" className="logout-button" onClick={logout}>Đăng xuất</button>
      </header>

      <section className="hero-strip">
        <div><span className="pulse-dot" /> VISION AI TRÊN THIẾT BỊ</div>
        <p>AI và Wi‑Fi CSI xử lý tại thiết bị; nguồn Imou Cloud vẫn đi qua hạ tầng Imou.</p>
      </section>

      <section className="dashboard">
        <div className="camera-card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">CAMERA TRÌNH DUYỆT</p>
              <h2>Giám sát trực tiếp</h2>
            </div>
            <span className={`live-pill ${running ? 'active' : ''}`}>● {running ? 'ĐANG CHẠY' : 'SẴN SÀNG'}</span>
          </div>

          <div className="camera-stage">
            <video
              ref={videoRef}
              muted
              playsInline
              className={running ? 'source-video visible' : 'source-video'}
            />
            <canvas ref={canvasRef} className={running ? 'camera-canvas visible' : 'camera-canvas'} />
            {!running && (
              <div className="camera-placeholder">
                <div className="camera-icon">◉</div>
                <h3>{loading ? 'Đang tải trí tuệ nhân tạo…' : 'Bật camera để bắt đầu'}</h3>
                <p>{loading ? loadingText : 'Hệ thống sẽ xin quyền camera và tải model vào bộ nhớ của trình duyệt.'}</p>
                <button type="button" onClick={startCamera} disabled={loading}>
                  {loading ? <><span className="spinner" /> Đang chuẩn bị</> : 'Bật camera'}
                </button>
              </div>
            )}
          </div>

          {running && (
            <div className={`status-overlay ${level}`}>
              <span>{level === 'danger' ? 'NGUY HIỂM' : level === 'warning' ? 'CẢNH BÁO' : 'ỔN ĐỊNH'}</span>
              <div><strong>{headline}</strong><small>{detail}</small></div>
            </div>
          )}

          <div className="camera-actions">
            <label className="camera-picker">
              <span className="mini-label">LOẠI NGUỒN</span>
              <select
                value={videoSource}
                disabled={running || loading}
                onChange={(event) => setVideoSource(event.target.value as VideoSource)}
                aria-label="Chọn loại nguồn video"
              >
                <option value="webcam">Webcam / OBS Virtual Camera</option>
                <option value="imou">Imou Cloud</option>
                {isDesktop && <option value="rtsp">Camera RTSP · mọi hãng</option>}
              </select>
            </label>
            <label className="camera-picker">
              <span className="mini-label">NGUỒN CAMERA</span>
              {videoSource === 'rtsp' ? (
                <select
                  value={selectedRtspId}
                  disabled={running || loading}
                  onChange={(event) => setSelectedRtspId(event.target.value)}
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
                  disabled={running || loading || videoSource === 'imou'}
                  onChange={(event) => setSelectedCameraId(event.target.value)}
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
            <div><span className="mini-label">MODEL</span><strong>{loadedModels}/5 đã tải</strong></div>
            <div><span className="mini-label">XỬ LÝ</span><strong>{backend}</strong></div>
            <div><span className="mini-label">TỐC ĐỘ</span><strong>{fps || '—'} FPS</strong></div>
            {running && <button className="stop-button" type="button" onClick={() => stopCamera()}>Dừng camera</button>}
          </div>
          {error && <div className="error-banner">{error}</div>}
          {isDesktop && videoSource === 'rtsp' && (
            <div className="rtsp-panel">
              <p className="eyebrow">CAMERA CORE · RTSP / ONVIF</p>
              <ul className="rtsp-list">
                {rtspCameras.map((camera) => (
                  <li key={camera.id}>
                    <div>
                      <strong>{camera.name}</strong>
                      <small>{camera.source.toUpperCase()} · {camera.address}{camera.transcode ? ' · chuyển mã H.265' : ''}</small>
                    </div>
                    <button type="button" disabled={running || Boolean(cameraAction)} onClick={() => testSavedCamera(camera.id)}>
                      Kiểm tra
                    </button>
                    <button type="button" disabled={running || Boolean(cameraAction)} onClick={() => removeRtspCamera(camera.id)}>
                      Xóa
                    </button>
                  </li>
                ))}
                {!rtspCameras.length && <li className="rtsp-empty">Chưa có camera nào. Thêm bên dưới.</li>}
              </ul>
              <div className="onvif-box">
                <div className="onvif-heading">
                  <div><strong>Tự động tìm camera trong mạng</strong><small>Hoạt động với camera có chuẩn ONVIF Profile S/T.</small></div>
                  <button type="button" disabled={Boolean(cameraAction)} onClick={scanOnvif}>Quét ONVIF</button>
                </div>
                {onvifCameras.length > 0 && (
                  <div className="rtsp-form onvif-form">
                    <select
                      value={onvifDraft.discoveryId}
                      onChange={(event) => setOnvifDraft({ ...onvifDraft, discoveryId: event.target.value })}
                    >
                      {onvifCameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name} · {camera.address}</option>)}
                    </select>
                    <input value={onvifDraft.name} placeholder="Tên gợi nhớ (không bắt buộc)" onChange={(event) => setOnvifDraft({ ...onvifDraft, name: event.target.value })} />
                    <input value={onvifDraft.username} autoComplete="username" placeholder="Tài khoản camera" onChange={(event) => setOnvifDraft({ ...onvifDraft, username: event.target.value })} />
                    <input type="password" value={onvifDraft.password} autoComplete="current-password" placeholder="Mật khẩu camera" onChange={(event) => setOnvifDraft({ ...onvifDraft, password: event.target.value })} />
                    <label className="rtsp-check"><input type="checkbox" checked={onvifDraft.transcode} onChange={(event) => setOnvifDraft({ ...onvifDraft, transcode: event.target.checked })} />Buộc chuyển mã H.265</label>
                    <button type="button" disabled={Boolean(cameraAction)} onClick={addOnvifCamera}>Thêm camera đã chọn</button>
                  </div>
                )}
              </div>
              <p className="rtsp-divider">HOẶC NHẬP RTSP THỦ CÔNG</p>
              <div className="rtsp-form">
                <input
                  value={rtspDraft.name}
                  placeholder="Tên (vd: Cửa trước)"
                  onChange={(event) => setRtspDraft({ ...rtspDraft, name: event.target.value })}
                />
                <input
                  value={rtspDraft.url}
                  placeholder="rtsp://user:matkhau@192.168.1.50:554/stream1"
                  onChange={(event) => setRtspDraft({ ...rtspDraft, url: event.target.value })}
                />
                <label className="rtsp-check">
                  <input
                    type="checkbox"
                    checked={rtspDraft.transcode}
                    onChange={(event) => setRtspDraft({ ...rtspDraft, transcode: event.target.checked })}
                  />
                  Camera dùng H.265 (cần chuyển mã, tốn CPU hơn)
                </label>
                <button type="button" disabled={Boolean(cameraAction)} onClick={addRtspCamera}>Kiểm tra và thêm</button>
              </div>
              {cameraAction && <div className="camera-action"><span className="spinner" /> {cameraAction}</div>}
              {rtspError && <div className="error-banner">{rtspError}</div>}
            </div>
          )}
        </div>

        <aside className="side-column">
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
            <div className="metric"><span><i className="dot sensing" />Wi‑Fi CSI</span><strong>{wifiStateLabel}</strong></div>
            <div className="notice">{loadingText}</div>
          </div>

          <div className="rules-panel">
            <div className="rules-heading"><div><p className="eyebrow">QUY TẮC THỰC TẾ</p><h2>Đang bảo vệ</h2></div><span>9 NHÓM</span></div>
            <div className="rule-chips">
              <span>Ngồi cầm điện thoại</span><span>Dao / súng</span>
              <span>Đấm / tát / bạo lực</span><span>Che mặt</span>
              <span>Đông người ≥ {CROWD_PERSON_THRESHOLD}</span><span>Camera bị che / lóa</span>
              <span>Xâm nhập vùng cấm</span><span>Vùng mù CSI</span><span>Mất camera</span>
            </div>
            <p>Hành động bạo lực cần cùng vị trí qua nhiều lần quét và có chuyển động camera hoặc CSI.</p>
          </div>

          <div className={`zone-panel ${zoneConfig.enabled ? 'zone-enabled' : ''}`}>
            <div className="zone-heading">
              <div><p className="eyebrow">VÙNG GIÁM SÁT</p><h2>Phát hiện xâm nhập</h2></div>
              <button
                type="button"
                className={zoneConfig.enabled ? 'active' : ''}
                aria-pressed={zoneConfig.enabled}
                onClick={toggleIntrusionZone}
              >
                {zoneConfig.enabled ? 'ĐANG BẬT' : 'ĐANG TẮT'}
              </button>
            </div>
            <p className="zone-copy">Đặt một vùng chữ nhật theo phần trăm khung hình. Cảnh báo chỉ bật sau nhiều lần thấy đúng người trong vùng.</p>
            <div className="zone-grid">
              {([
                ['left', 'TRÁI', 0, 95],
                ['top', 'TRÊN', 0, 95],
                ['width', 'RỘNG', 5, 100],
                ['height', 'CAO', 5, 100],
              ] as const).map(([field, label, min, max]) => (
                <label key={field}>
                  <span>{label} (%)</span>
                  <input
                    type="number"
                    min={min}
                    max={max}
                    step="1"
                    inputMode="decimal"
                    value={zoneDraft[field]}
                    onChange={(event) => setZoneDraft((current) => ({
                      ...current,
                      [field]: event.target.value,
                    }))}
                  />
                </label>
              ))}
            </div>
            {zoneError && <p className="zone-error" role="alert">{zoneError}</p>}
            <div className="zone-actions">
              <button type="button" onClick={saveIntrusionZone}>Lưu vùng</button>
              <small>Mặc định tắt · cấu hình chỉ lưu trong trình duyệt này</small>
            </div>
          </div>

          <div className={`wifi-panel wifi-${wifi.status}`}>
            <div className="wifi-heading">
              <div><p className="eyebrow">CẢM BIẾN BỔ SUNG</p><h2>Wi‑Fi Sensing</h2></div>
              <span>{wifiStatusLabel}</span>
            </div>
            <p className="wifi-copy">ESP32 gửi trạng thái hiện diện và chuyển động qua USB Serial. Dữ liệu chỉ được dùng để bổ sung vùng mù của camera.</p>
            <div className="wifi-grid">
              <div><span>HIỆN DIỆN</span><strong>{wifi.sample ? wifi.sample.presence ? 'Có người' : 'Không có người' : '—'}</strong></div>
              <div><span>CHUYỂN ĐỘNG</span><strong>{wifi.sample ? `${Math.round(wifi.sample.motion * 100)}%` : '—'}</strong></div>
              <div><span>TIN CẬY</span><strong>{wifi.sample ? `${Math.round(wifi.sample.confidence * 100)}%` : '—'}</strong></div>
              <div><span>THIẾT BỊ</span><strong>{wifi.sample?.device || wifi.lastSample?.device || 'ESP32 CSI'}</strong></div>
            </div>
            {wifi.error && <p className="wifi-error">{wifi.error}</p>}
            <div className="wifi-actions">
              {wifi.status === 'connected' ? (
                <button type="button" onClick={() => void wifi.disconnect()}>Ngắt kết nối</button>
              ) : (
                <button type="button" disabled={!wifi.supported || wifi.status === 'connecting'} onClick={() => void wifi.connect()}>
                  {wifi.status === 'connecting' ? 'Đang kết nối…' : 'Kết nối ESP32'}
                </button>
              )}
              <small>115200 baud · JSON từng dòng</small>
            </div>
          </div>

          <div className="privacy-panel">
            <div className="shield">✓</div>
            <div><strong>AI nhận diện chạy trên thiết bị</strong><p>RTSP/ONVIF và CSI chạy cục bộ; Imou Cloud chỉ dùng khi bạn chủ động chọn nguồn Imou.</p></div>
          </div>
        </aside>
      </section>

      <section className="history-card">
        <div className="history-heading">
          <div><p className="eyebrow">LƯU TRÊN TRÌNH DUYỆT NÀY</p><h2>Lịch sử cảnh báo</h2></div>
          <div className="history-heading-actions">
            {history.some((item) => item.feedback && item.feedback.verdict !== 'unsure') && (
              <button type="button" onClick={exportReviewedDataset}>Xuất dữ liệu đã duyệt</button>
            )}
            {history.length > 0 && <button type="button" onClick={clearHistory}>Xóa lịch sử</button>}
          </div>
        </div>
        {history.length ? (
          <div className="history-list">
            {history.slice(0, 8).map((item) => (
              <article
                key={item.id}
                className={`${item.level}${item.image ? ' has-evidence' : ''}`}
                onClick={item.image ? () => setEvidencePreview(item) : undefined}
                role={item.image ? 'button' : undefined}
                tabIndex={item.image ? 0 : undefined}
              >
                {item.image ? (
                  <img className="history-thumb" src={item.image} alt={`Bằng chứng: ${item.label}`} />
                ) : (
                  <span className="history-symbol">{item.level === 'danger' ? '!' : '△'}</span>
                )}
                <div><strong>{item.label}</strong><time>{item.time}</time></div>
              </article>
            ))}
          </div>
        ) : <div className="empty-history">Chưa có cảnh báo nào trên trình duyệt này.</div>}
      </section>

      <VideoSearchPanel />
      <VoiceAiPanel />

      {evidencePreview && (
        <div className="evidence-lightbox" role="dialog" aria-modal="true" onClick={() => setEvidencePreview(null)}>
          <div className="evidence-lightbox-body" onClick={(event) => event.stopPropagation()}>
            <img src={evidencePreview.image} alt={`Bằng chứng: ${evidencePreview.label}`} />
            <div className="evidence-lightbox-caption">
              <strong>{evidencePreview.label}</strong>
              <time>{evidencePreview.time}</time>
            </div>
            <div className="evidence-feedback" aria-label="Đánh giá kết quả nhận diện">
              <p>Kết quả này có đúng không? Mẫu chưa duyệt hoặc “Không chắc” sẽ không được xuất vào dữ liệu training.</p>
              <div className="feedback-verdicts">
                <button type="button" className={evidencePreview.feedback?.verdict === 'correct' ? 'selected' : ''} onClick={() => reviewAlert(evidencePreview, 'correct')}>✓ Đúng</button>
                <button type="button" className={evidencePreview.feedback?.verdict === 'unsure' ? 'selected' : ''} onClick={() => reviewAlert(evidencePreview, 'unsure')}>? Không chắc</button>
              </div>
              <strong>Nếu sai, chọn lý do:</strong>
              <div className="feedback-reasons">
                {([
                  ['wrong_class', 'Sai lớp'], ['false_positive', 'Báo động giả'],
                  ['missed_person_association', 'Ghép sai người'], ['posture_wrong', 'Sai tư thế'],
                  ['phone_wrong', 'Sai điện thoại'], ['weapon_wrong', 'Sai vũ khí'],
                  ['behavior_wrong', 'Sai hành vi'], ['occlusion', 'Bị che khuất'],
                  ['bad_image', 'Ảnh xấu'], ['other', 'Khác'],
                ] as const).map(([reason, label]) => (
                  <button key={reason} type="button" className={evidencePreview.feedback?.reasons.includes(reason) ? 'selected' : ''} onClick={() => reviewAlert(evidencePreview, 'wrong', [reason])}>{label}</button>
                ))}
              </div>
            </div>
            <button type="button" onClick={() => setEvidencePreview(null)}>Đóng</button>
          </div>
        </div>
      )}
    </main>
  );
}
