'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type * as Ort from 'onnxruntime-web';
import {
  confirmSpatialDetections,
  createModelSession,
  decodeDetections,
  fetchModelBytes,
  probeSessionShape,
  releaseSessions,
  deduplicatePeople,
  drawDetections,
  filterKnifeDetections,
  freshSpatialDetections,
  inferCoarsePosture,
  loadManifest,
  loadOrt,
  MODEL_ASSET_VERSION,
  postureOf,
  runModel,
  runSession,
  selectClosePhoneFallback,
  webGpuAdapterAvailable,
  type Detection,
  type ModelKey,
  type ModelManifest,
  type OrtSession,
} from './vision';
import {
  createPostureStabilizerState,
  postureAgreement,
  stabilizePostureDetections,
} from '../lib/ai/posture-stabilizer.ts';
// Shared with the replay harness so a benchmark cannot grade evidence
// differently from the live loop.
import { describeKnives, describePeople, describePhones } from '../lib/ai/observation.ts';
import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  evaluateFrame,
  type BehaviorEvent,
  type FrameObservation,
} from '../lib/ai/decision-engine.ts';
import {
  browserDeliveryEnvironment,
  deliverAlert,
  deliveryIdempotencyKey,
  type AlertDeliveryReport,
} from '../lib/alert-delivery.ts';
import { unavailableBehaviorSummary } from '../lib/ai/behavior-capabilities.ts';
import {
  describeRegistry,
  resolveModelRegistry,
  validateSessionContract,
  type ModelRegistry,
} from '../lib/ai/model-registry.ts';
import { commitProbedSession, ModelLoadCancelledError } from '../lib/ai/model-session.ts';
import { boundClipStore, createClipBuffer, type StoredClip } from '../lib/video-search/clip-buffer.ts';
import {
  clearLocalClips,
  localClipBlob,
  localClipMetadata,
  persistLocalClip,
} from '../lib/video-search/local-clip-store.ts';
import { createPerfWindow, describeBudget } from '../lib/perf/budget.ts';
import {
  desktopBridge,
  playRtspCamera,
  type DesktopCamera,
  type DiscoveredCamera,
  type RtspSession,
} from './desktop-camera';
import {
  createFrameClock,
  frameStatusMessage,
  sampleFrameClock,
  type FrameSample,
} from './frame-clock';
import {
  analyzeFrameSample,
  cameraQualityMessage,
  CROWD_PERSON_THRESHOLD,
  isInferenceRunCurrent,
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
  /** Why the system decided this, recorded at decision time rather than
   * reconstructed later. Absent on records restored from the server, which only
   * stores the operator-facing fields. */
  evidence?: EventEvidence;
  /** Whether the record is known to have reached the server. `undefined` means
   * restored from the server (so, by definition, stored). */
  delivery?: { synced: boolean; error: string | null };
  /** Present when the seconds before this alert were captured. The bytes stay in
   * this tab; the server is told only that a clip exists and how long it is. */
  clip?: { startMs: number; endMs: number; byteLength: number };
};

/** Everything needed to re-examine a decision, captured from the frame that
 * caused it.
 *
 * The previous code read `overlayDetectionsRef.current` inside
 * `captureEvidenceImage()`, but that ref was only assigned *after* every
 * `saveAlert()` call in the cycle — so the saved thumbnail always carried the
 * boxes from the previous frame, and the one frame a reviewer would want to check
 * was the one frame never drawn. Evidence is now built once, before any event is
 * emitted, and passed by value. */
type EventEvidence = Readonly<{
  frameId: number;
  mediaTime: number;
  captureTime: number;
  behavior: string;
  trackId: number | null;
  confidence: number | null;
  confidenceBasis: string;
  reason: string;
  modelVersion: string;
  configVersion: string;
  thresholds: Readonly<Record<string, number>>;
}>;

/** The frame an event was decided on, with its detections frozen. */
type FrameResult = Readonly<{
  sample: FrameSample;
  width: number;
  height: number;
  detections: readonly Detection[];
  /** Small JPEG for the operator's list. Never the review artefact. */
  thumbnail?: string;
  /** Full-resolution crop-free capture, only when the operator opted in. */
  fullFrame?: string;
}>;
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
const EVIDENCE_COLLECTION_KEY = 'visionai-evidence-collection-v1';
/** Identifies the exact decision configuration an event was produced under, so a
 * metric can never be attributed to thresholds that were not in force. Bump it
 * whenever any threshold or confirmation window below changes. */
const DECISION_CONFIG_VERSION = '2026-09-13-r1';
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

/** A model the bundle never contained. Distinct from a load failure so the UI can
 * say "not in this build" instead of implying a retry might work. */
class ModelUnavailableError extends Error {}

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
  const registryRef = useRef<ModelRegistry | null>(null);
  /** Result of an actual adapter request, resolved before the runtime is created
   * so the proxy-worker decision is made on a GPU that exists. */
  const preferWebGpuRef = useRef(false);
  /** Real SHA-256 of the weights in use, so an event's modelVersion names the
   * artefact that produced it instead of a build-time constant. */
  const modelHashRef = useRef<Partial<Record<ModelKey, string | null>>>({});
  const ortRef = useRef<typeof Ort | null>(null);
  const runningRef = useRef(false);
  const startingRef = useRef(false);
  const loopTimerRef = useRef<number | null>(null);
  const runGenerationRef = useRef(0);
  const cycleRef = useRef(0);
  const cachedPostureRef = useRef<Detection[]>([]);
  const postureStabilizerRef = useRef(createPostureStabilizerState());
  const frameClockRef = useRef(createFrameClock());
  const decisionRef = useRef(createDecisionState());
  const videoFrameCallbackRef = useRef<{ handle: number; presentedFrames: number; mediaTime: number } | null>(null);
  const cachedFallbackRef = useRef<Detection[]>([]);
  const previousFallbackRef = useRef<Detection[]>([]);
  const fallbackScanAtRef = useRef(0);
  const cachedKnifeRef = useRef<Detection[]>([]);
  const previousKnifeRef = useRef<Detection[]>([]);
  const knifeScanAtRef = useRef(0);
  const qualityCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const qualityGrayRef = useRef<Uint8Array | null>(null);
  const lastFrameStartedRef = useRef(0);
  const backendRef = useRef('Chưa khởi động');
  const wifiSampleRef = useRef<WifiSensingSample | null>(null);
  const intrusionTrackerRef = useRef(createIntrusionTrackerState());
  const zoneConfigRef = useRef<IntrusionZoneConfig>(DEFAULT_INTRUSION_ZONE_CONFIG);
  // Stage timings for the current cycle, so a slow machine can be diagnosed from
  // where the time goes rather than from the end-to-end FPS alone.
  const stageTimingRef = useRef({ capture: 0, quality: 0, inference: 0, decode: 0, decide: 0, draw: 0 });
  const frameCountersRef = useRef({ decoded: 0, scored: 0, repeated: 0, stale: 0, unusable: 0 });
  const perfReportedAtRef = useRef(0);
  /** Recent cycles, so the panel can report percentiles instead of whatever the
   * last cycle happened to cost. Up to two minutes at the 10 Hz target; a slower
   * backend naturally covers a longer wall-clock period with the same 1,200 samples. */
  const perfWindowRef = useRef(createPerfWindow(1_200));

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
  const [modelRegistryState, setModelRegistryState] = useState('Chưa đọc manifest');
  const [perfState, setPerfState] = useState('Chưa đo');
  const [headline, setHeadline] = useState('Sẵn sàng giám sát');
  const [detail, setDetail] = useState('Bật camera để nhận diện ngay trên thiết bị của bạn.');
  const [level, setLevel] = useState<'idle' | 'safe' | 'warning' | 'danger'>('idle');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AlertRecord[]>([]);
  // Empty because nothing happened, or empty because the server could not read
  // the store? Those look identical in the list, and showing "chưa có cảnh báo"
  // over a broken backend tells the operator the opposite of the truth.
  const [historyNotice, setHistoryNotice] = useState('');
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
  const [frameState, setFrameState] = useState('Chưa quét');
  const [deliveryState, setDeliveryState] = useState<{ pending: number; failed: number; lastError: string | null }>(
    { pending: 0, failed: 0, lastError: null },
  );
  // Off by default: a full-resolution frame per event is the only artefact a
  // reviewer can re-score, and also personal data. Retention is bounded by
  // EVIDENCE_FULL_FRAME_LIMIT so enabling it cannot grow without limit.
  const [collectFullFrames, setCollectFullFrames] = useState(false);
  const collectFullFramesRef = useRef(false);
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
        .then(async (response) => ({
          ok: response.ok,
          status: response.status,
          payload: response.ok ? await response.json() as { alerts?: AlertRecord[] } : null,
        }))
        .then(async ({ ok, status, payload }) => {
          if (historyMutationRef.current !== restoreRevision) return;
          const alerts = Array.isArray(payload?.alerts) ? payload.alerts : [];
          let restored = alerts;
          if (alerts.length) {
            try {
              const clips = await localClipMetadata(alerts.map((item) => item.id));
              if (historyMutationRef.current !== restoreRevision) return;
              const byId = new Map(clips.map((clip) => [clip.id, clip]));
              restored = alerts.map((item) => {
                const clip = byId.get(item.id);
                return clip
                  ? { ...item, clip: { startMs: clip.startMs, endMs: clip.endMs, byteLength: clip.byteLength } }
                  : item;
              });
            } catch {
              // IndexedDB can be unavailable in private/restricted browser modes.
              // Server history is still valid; only local clip recovery is lost.
            }
          }
          setHistory(restored);
          if (ok) return setHistoryNotice('');
          setHistoryNotice(
            status === 503
              ? 'Kho dữ liệu trên máy chủ chưa sẵn sàng nên chưa đọc được lịch sử cảnh báo.'
              : status === 401
                ? 'Phiên đăng nhập đã hết hạn nên chưa đọc được lịch sử cảnh báo.'
                : `Máy chủ trả lỗi ${status} khi đọc lịch sử cảnh báo.`,
          );
        })
        .catch(() => {
          if (historyMutationRef.current !== restoreRevision) return;
          setHistory([]);
          setHistoryNotice('Không kết nối được máy chủ nên chưa đọc được lịch sử cảnh báo.');
        });
      const storedCollection = localStorage.getItem(EVIDENCE_COLLECTION_KEY) === '1';
      collectFullFramesRef.current = storedCollection;
      setCollectFullFrames(storedCollection);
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
      // Only stopCamera() used to free the inference sessions, and unmounting is
      // not stopping: logging out or navigating away with models loaded left
      // every WASM/WebGPU heap and its weights alive for the rest of the tab.
      const sessions = Object.values(sessionsRef.current);
      sessionsRef.current = {};
      modelHashRef.current = {};
      void releaseSessions(sessions);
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

  // Thumbnails are downsized and re-encoded as JPEG so the operator's list stays
  // bounded; a small image is enough to recognize the scene, and deliberately not
  // enough to re-score a detection.
  const EVIDENCE_MAX_WIDTH = 480;
  // Full-resolution captures are what a reviewer actually needs. Kept in memory
  // only, newest first, and capped: evidence collection must have a finite
  // footprint rather than accumulating for the life of the session.
  const EVIDENCE_FULL_FRAME_LIMIT = 20;
  const fullFrameStoreRef = useRef<Array<{ id: string; dataUrl: string }>>([]);
  /** How far back a clip reaches, and how much video is held to make that
   * possible. Both bound memory in a tab that runs for a whole shift. */
  const CLIP_WINDOW_MS = 8_000;
  const CLIP_BUFFER_BYTES = 24 * 1024 * 1024;
  /** Clips already cut, kept for the operator to save. Bounded by count and by
   * bytes, because one clip is measured in megabytes and a busy hour produces
   * many; the oldest go first, exactly like the evidence images above. */
  const CLIP_STORE_LIMIT = 5;
  const CLIP_STORE_BYTES = 48 * 1024 * 1024;
  const clipBufferRef = useRef(createClipBuffer({
    maxBytes: CLIP_BUFFER_BYTES,
    maxDurationMs: CLIP_WINDOW_MS + 4_000,
  }));
  const clipStoreRef = useRef<StoredClip[]>([]);

  /** Render one frozen frame plus the boxes from that same frame.
   *
   * Takes the detections as an argument rather than reading a ref, which is the
   * whole point: the ref was written after the alerts were saved, so the saved
   * image carried the previous cycle's boxes. */
  function renderFrameImage(
    source: HTMLCanvasElement,
    detections: readonly Detection[],
    maxWidth: number,
    quality: number,
  ): string | undefined {
    if (!source.width || !source.height) return undefined;
    const scale = Math.min(1, maxWidth / source.width);
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const snapshot = document.createElement('canvas');
    snapshot.width = width;
    snapshot.height = height;
    const context = snapshot.getContext('2d');
    if (!context) return undefined;
    context.drawImage(source, 0, 0, width, height);
    drawDetections(context, detections.map((item) => ({
      ...item,
      x1: item.x1 * scale, y1: item.y1 * scale, x2: item.x2 * scale, y2: item.y2 * scale,
    })));
    try {
      return snapshot.toDataURL('image/jpeg', quality);
    } catch {
      // toDataURL throws on a tainted canvas (a cross-origin video frame);
      // losing the image must never break the alert itself.
      return undefined;
    }
  }

  function activeCameraIdentity() {
    const activeRtspCamera = videoSource === 'rtsp' ? rtspCameras.find((camera) => camera.id === selectedRtspId) : undefined;
    const activeWebcam = videoSource !== 'rtsp' ? cameras.find((camera) => camera.deviceId === selectedCameraId) : undefined;
    return {
      cameraId: activeRtspCamera?.id || (videoSource === 'imou' ? 'imou' : activeWebcam?.deviceId || 'default'),
      cameraName: activeRtspCamera?.name || (videoSource === 'imou' ? 'Imou Cloud' : activeWebcam?.label || 'Camera mặc định'),
    };
  }

  /** Hand the clip to the operator as a file. The object URL is created for this
   * click and revoked straight after: holding one open would pin the whole clip
   * in memory for as long as the tab lives. */
  async function saveClip(item: AlertRecord) {
    const stored = clipStoreRef.current.find((entry) => entry.id === item.id);
    // The hot path stays in memory; after a refresh recover the same bounded clip
    // from IndexedDB on this device. Bytes never go to the hosted database.
    const blob = stored
      ? new Blob([...stored.clip.parts], { type: 'video/mp4' })
      : await localClipBlob(item.id).catch(() => null);
    if (!blob) {
      setHistoryNotice('Đoạn video cục bộ này không còn trên thiết bị. Metadata cảnh báo vẫn được giữ trên máy chủ.');
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `visionai-${item.id}.mp4`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  /** Persist one confirmed behaviour event together with the frame that caused
   * it, and report whether it actually reached the server. */
  function deliverEvent(event: BehaviorEvent, result: FrameResult) {
    const occurredAt = new Date().toISOString();
    const { cameraId, cameraName } = activeCameraIdentity();
    const id = deliveryIdempotencyKey({
      cameraId,
      behavior: event.behavior,
      trackId: event.trackId,
      occurredAt,
      frameId: event.frameId,
    });
    const evidence: EventEvidence = {
      frameId: event.frameId,
      mediaTime: event.mediaTime,
      captureTime: event.captureTime,
      behavior: event.behavior,
      trackId: event.trackId,
      confidence: event.confidence,
      confidenceBasis: event.confidenceBasis,
      reason: event.reason,
      modelVersion: event.modelVersion,
      configVersion: event.configVersion,
      thresholds: {
        phoneConfirmMs: DEFAULT_DECISION_OPTIONS.phoneConfirmMs,
        knifeConfirmMs: DEFAULT_DECISION_OPTIONS.knifeConfirmMs,
        crowdPersonThreshold: DEFAULT_DECISION_OPTIONS.crowdPersonThreshold,
        crowdConfirmMs: DEFAULT_DECISION_OPTIONS.crowdConfirmMs,
      },
    };
    const item: AlertRecord = {
      id,
      label: event.label,
      level: event.level,
      image: result.thumbnail,
      occurredAt,
      cameraId,
      evidence,
      delivery: { synced: false, error: null },
      time: new Intl.DateTimeFormat('vi-VN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        day: '2-digit', month: '2-digit', year: 'numeric',
      }).format(new Date()),
    };
    // Cut from what the player already received, around the media time this
    // event was decided on - the same clock the stream stamps fragments with.
    const clip = videoSource === 'rtsp'
      ? clipBufferRef.current.clipAround(Math.round(event.mediaTime * 1000), CLIP_WINDOW_MS)
      : null;
    if (clip) {
      item.clip = { startMs: clip.startMs, endMs: clip.endMs, byteLength: clip.byteLength };
      clipStoreRef.current = boundClipStore(
        [{ id, clip }, ...clipStoreRef.current],
        { maxEntries: CLIP_STORE_LIMIT, maxBytes: CLIP_STORE_BYTES },
      );
      void persistLocalClip(id, clip, {
        maxEntries: CLIP_STORE_LIMIT,
        maxBytes: CLIP_STORE_BYTES,
      }).catch(() => {
        // Private/restricted browser modes may refuse IndexedDB. The in-memory
        // clip remains available for this session and alert delivery must proceed.
      });
    }
    if (result.fullFrame) {
      const store = [{ id, dataUrl: result.fullFrame }, ...fullFrameStoreRef.current]
        .slice(0, EVIDENCE_FULL_FRAME_LIMIT);
      fullFrameStoreRef.current = store;
    }
    historyMutationRef.current += 1;
    setHistory((previous) => [item, ...previous].slice(0, 50));
    setDeliveryState((previous) => ({ ...previous, pending: previous.pending + 1 }));

    persistHistory(async () => {
      const report: AlertDeliveryReport = await deliverAlert(browserDeliveryEnvironment(), {
        id,
        label: event.label,
        level: event.level,
        time: item.time,
        occurredAt,
        cameraId,
        cameraName,
        image: result.thumbnail,
        clip: item.clip,
        evidence: {
          behavior: event.behavior,
          trackId: event.trackId,
          frameId: event.frameId,
          mediaTime: event.mediaTime,
          confidence: event.confidence,
          confidenceBasis: event.confidenceBasis,
          reason: event.reason,
          modelVersion: event.modelVersion,
          configVersion: event.configVersion,
        },
      });
      const failure = report.results.find((entry) => !entry.ok && entry.target !== 'notification');
      // A 401 means the session expired. The 60-second heartbeat would find it
      // eventually, and in the meantime every confirmed event would be lost with
      // only a line in the sync column to show it, so react to the first one.
      if (report.results.some((entry) => entry.status === 401)) {
        setError('Phiên đăng nhập đã hết hạn nên cảnh báo không được lưu. Đang đăng nhập lại.');
        window.location.replace('/login?expired=1');
      }
      historyMutationRef.current += 1;
      setHistory((previous) => previous.map((entry) => entry.id === id
        ? { ...entry, delivery: { synced: report.synced, error: failure?.error ?? null } }
        : entry));
      setDeliveryState((previous) => ({
        pending: Math.max(0, previous.pending - 1),
        failed: previous.failed + (report.synced ? 0 : 1),
        lastError: report.synced ? previous.lastError : failure?.error ?? 'Không gửi được cảnh báo.',
      }));
    });
  }

  /** Opt-in, persisted, and bounded. Full-resolution frames are the only artefact
   * a reviewer can actually re-score, but they are also personal data, so the
   * operator turns them on deliberately and only the most recent
   * EVIDENCE_FULL_FRAME_LIMIT are retained. */
  function persistEvidenceCollection(enabled: boolean) {
    collectFullFramesRef.current = enabled;
    setCollectFullFrames(enabled);
    if (!enabled) fullFrameStoreRef.current = [];
    try {
      localStorage.setItem(EVIDENCE_COLLECTION_KEY, enabled ? '1' : '0');
    } catch {
      // Private-mode storage refusal must not stop the setting taking effect for
      // this session.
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
    if (!ortRef.current) ortRef.current = await loadOrt(preferWebGpuRef.current);
    if (!manifestRef.current) manifestRef.current = await loadManifest();
    if (!registryRef.current) {
      registryRef.current = resolveModelRegistry(manifestRef.current);
      setModelRegistryState(describeRegistry(registryRef.current));
    }
    return { ort: ortRef.current, manifest: manifestRef.current, registry: registryRef.current };
  }

  /** `isCurrent` is checked at the one moment that matters: just before the
   * session is published to the refs. A model that finished downloading after the
   * operator stopped the camera must not be registered — stopCamera() has already
   * emptied sessionsRef, so nothing would ever free it. */
  async function ensureModel(
    key: ModelKey,
    label: string,
    preferWebGpu: boolean,
    isCurrent: () => boolean = () => true,
  ) {
    if (sessionsRef.current[key]) return;
    const { ort, manifest, registry } = await ensureRuntime();
    const availability = registry.models[key];
    if (!availability?.loadable) {
      // Not a failure to report as one: this asset was never published, so
      // fetching it would only produce a 404 and a misleading "chưa tải được".
      throw new ModelUnavailableError(availability?.reason ?? 'Model không có trong bản build.');
    }
    const reusable = (Object.entries(sessionsRef.current) as Array<[ModelKey, OrtSession | undefined]>)
      .find(([loadedKey, session]) => session && manifest[loadedKey].url === manifest[key].url)?.[1];
    if (reusable) {
      sessionsRef.current[key] = reusable;
      modelHashRef.current[key] = modelHashRef.current[
        (Object.keys(manifest) as ModelKey[]).find((other) => manifest[other].url === manifest[key].url) ?? key
      ];
      setLoadedModels(Object.keys(sessionsRef.current).length);
      return;
    }
    setLoadingText(`Đang tải ${label}…`);
    const spec = manifest[key];
    // External-data models have to be loaded by URL so the runtime can resolve
    // each shard; nothing published currently uses them, and the registry records
    // that such a load is unverified rather than pretending otherwise.
    const verifiable = spec.externalData.length === 0;
    const fetched = verifiable ? await fetchModelBytes(spec.url, availability.sha256) : null;
    const loaded = await createModelSession(ort, spec, preferWebGpu, fetched?.bytes ?? spec.url);

    // Probe, validate, then register — or release. A session that cannot prove it
    // runs must never reach sessionsRef: nothing frees it until the operator stops
    // the camera, and the detection loop would keep scoring frames through it.
    await commitProbedSession(label, {
      probe: () => probeSessionShape(ort, loaded.session, spec.inputSize),
      validate: (probe) => validateSessionContract(availability, loaded.session, probe),
      release: () => releaseSessions([loaded.session]),
      register: () => {
        // Throwing here is the cancellation path: commitProbedSession() releases
        // the session because registration did not happen.
        if (!isCurrent()) {
          throw new ModelLoadCancelledError(`Đã dừng camera trước khi ${label} tải xong.`);
        }
        sessionsRef.current[key] = loaded.session;
        modelHashRef.current[key] = fetched?.sha256 ?? null;
        const resolvedBackend = backendRef.current === 'CPU' || loaded.backend === 'CPU'
          ? 'CPU'
          : loaded.backend;
        backendRef.current = resolvedBackend;
        setBackend(resolvedBackend);
        setLoadedModels(Object.keys(sessionsRef.current).length);
      },
    });
  }

  /** Runs detached from startCamera(), so it can still be downloading long after
   * the operator pressed Dừng. `generation` is what tells it to stop and to hand
   * back any session that finished too late. */
  async function loadOptionalModels(preferWebGpu: boolean, generation: number) {
    const isCurrent = () => generation === runGenerationRef.current;
    const failed: string[] = [];
    const unavailable: string[] = [];
    // The legacy nine-class weapon model and the close-up phone fallback are both
    // absent from the bundle, and the registry says so, so neither is fetched. The
    // behaviors that depended on the weapon model are fail-closed via
    // lib/ai/behavior-capabilities.ts. Knife is a separate, real model.
    const { registry } = await ensureRuntime();
    for (const [key, label] of [
      ['phoneFallback', 'model điện thoại cận cảnh'],
      ['knife', 'model dao'],
    ] as const) {
      if (!isCurrent()) return;
      if (!registry.models[key]?.loadable) {
        unavailable.push(label);
        modelLoadFailedRef.current[key] = false;
        continue;
      }
      try {
        await ensureModel(key, label, preferWebGpu, isCurrent);
        modelLoadFailedRef.current[key] = false;
      } catch (reason) {
        // A deliberate stop is not a load failure, and saying "chưa tải được"
        // about it would send the operator looking for a problem that is not
        // there. The session was already released on the way out.
        if (reason instanceof ModelLoadCancelledError) return;
        console.error(reason);
        failed.push(label);
        modelLoadFailedRef.current[key] = true;
      }
    }
    // Three distinct outcomes, said as three different things: loaded, never
    // shipped, and tried but failed.
    const parts: string[] = [];
    if (failed.length) parts.push(`Chưa tải được: ${failed.join(', ')}`);
    if (unavailable.length) parts.push(`Không có trong bản build: ${unavailable.join(', ')}`);
    setLoadingText(parts.length
      ? `Model chính vẫn chạy · ${parts.join(' · ')}`
      : 'Đã tải các model khả dụng · Hành vi thiếu model được tắt rõ ràng');
  }

  function resetDetectionState() {
    cycleRef.current = 0;
    cachedPostureRef.current = [];
    postureStabilizerRef.current = createPostureStabilizerState();
    frameClockRef.current = createFrameClock();
    decisionRef.current = createDecisionState();
    frameCountersRef.current = { decoded: 0, scored: 0, repeated: 0, stale: 0, unusable: 0 };
    cachedFallbackRef.current = [];
    previousFallbackRef.current = [];
    fallbackScanAtRef.current = 0;
    cachedKnifeRef.current = [];
    previousKnifeRef.current = [];
    knifeScanAtRef.current = 0;
    qualityGrayRef.current = null;

    lastFrameStartedRef.current = 0;
    intrusionTrackerRef.current = createIntrusionTrackerState();
    setIntrusionState(zoneConfigRef.current.enabled ? 'Đang chờ người vào vùng' : 'Đã tắt');
    setFrameState('Chưa quét');
  }

  /** Everything time-based that a discontinuity in the video timeline
   * invalidates. The decision engine clears its own timers when it sees
   * `discontinuity`; these live outside it. */
  function resetTemporalTrackers() {
    postureStabilizerRef.current = createPostureStabilizerState();
    intrusionTrackerRef.current = createIntrusionTrackerState();
    cachedPostureRef.current = [];
    cachedFallbackRef.current = [];
    previousFallbackRef.current = [];
    fallbackScanAtRef.current = 0;
    cachedKnifeRef.current = [];
    previousKnifeRef.current = [];
    knifeScanAtRef.current = 0;
    qualityGrayRef.current = null;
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

  /** Track presented video frames exactly, when the browser can tell us.
   *
   * `requestVideoFrameCallback` reports `mediaTime` and `presentedFrames` for each
   * frame the compositor actually showed, which is the ground truth for "is this
   * new pixels". Where it is missing, app/frame-clock.ts falls back to comparing
   * `video.currentTime` — still media progress, never the wall clock. */
  function trackPresentedFrames(video: HTMLVideoElement, generation: number) {
    type FrameMetadata = { mediaTime: number; presentedFrames: number };
    type WithCallback = HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: (now: number, metadata: FrameMetadata) => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };
    const element = video as WithCallback;
    if (typeof element.requestVideoFrameCallback !== 'function') {
      videoFrameCallbackRef.current = null;
      return;
    }
    const step = (_now: number, metadata: FrameMetadata) => {
      if (generation !== runGenerationRef.current) return;
      const handle = element.requestVideoFrameCallback!(step);
      videoFrameCallbackRef.current = {
        handle,
        mediaTime: metadata.mediaTime,
        presentedFrames: metadata.presentedFrames,
      };
    };
    const handle = element.requestVideoFrameCallback(step);
    videoFrameCallbackRef.current = { handle, mediaTime: video.currentTime, presentedFrames: 0 };
  }

  function stopTrackingPresentedFrames(video: HTMLVideoElement | null) {
    const element = video as (HTMLVideoElement & { cancelVideoFrameCallback?: (handle: number) => void }) | null;
    const tracked = videoFrameCallbackRef.current;
    videoFrameCallbackRef.current = null;
    if (element?.cancelVideoFrameCallback && tracked) element.cancelVideoFrameCallback(tracked.handle);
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
    stopTrackingPresentedFrames(videoRef.current);
    releaseStream();
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    // The buffer holds live video; stopping the camera is the operator saying
    // they are done with it. Clips already cut stay - they belong to alerts the
    // operator has not reviewed yet.
    clipBufferRef.current.clear();
    // A new run is measured on its own. Carrying the previous run's cycles over
    // would let a camera that has been fixed keep reading as over budget.
    perfWindowRef.current.reset();
    perfReportedAtRef.current = 0;
    setPerfState('Chưa đo');
    const sessions = Object.values(sessionsRef.current);
    sessionsRef.current = {};
    modelHashRef.current = {};
    setLoadedModels(0);
    void releaseSessions(sessions);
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
        rtspSessionRef.current = await playRtspCamera(video, selectedRtspId, {
          // Only this source produces fragments; a webcam gives frames the
          // browser already owns and there is nothing to record.
          clipRecorder: clipBufferRef.current,
          // Failures after playback started used to be discarded entirely: the
          // promise had resolved, and the same `settled` flag gated the error
          // path. The operator watched a frozen frame behind a green badge.
          onRuntimeError: (failure) => {
            if (generation !== runGenerationRef.current) return;
            setError(failure.willReconnect
              ? `${failure.message} Đang thử kết nối lại (lần ${failure.attempt}).`
              : `${failure.message} Đã dừng thử kết nối lại.`);
            if (!failure.willReconnect) {
              stopCamera(false);
              setRunning(false);
              setHeadline('Mất kết nối camera RTSP');
              setDetail('Kiểm tra camera và mạng, sau đó bật lại.');
              setLevel('danger');
            }
          },
          onStateChange: (state) => {
            if (generation !== runGenerationRef.current) return;
            if (state === 'reconnecting') {
              setHeadline('Đang kết nối lại camera RTSP');
              setLevel('warning');
            }
            if (state === 'playing') setError('');
          },
        });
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
      trackPresentedFrames(video, generation);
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

      // An adapter, not just the object: see webGpuAdapterAvailable().
      const preferWebGpu = await webGpuAdapterAvailable();
      preferWebGpuRef.current = preferWebGpu;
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
      void loadOptionalModels(preferWebGpu, generation);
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

  /** Report what the decision engine concluded. Display only: every behaviour was
   * already evaluated and every event already emitted before this runs. */
  function applyDecision(decision: ReturnType<typeof evaluateFrame>['decision'], sample: FrameSample) {
    setFrameState(frameStatusMessage(sample));
    setCameraQualityState(decision.behaviors.camera_quality.detail);
    setKnifeState(!sessionsRef.current.knife && modelLoadFailedRef.current.knife
      ? 'Không khả dụng · model chưa tải được'
      : decision.behaviors.knife_holder.detail);
    setPhoneState(decision.behaviors.sitting_phone.detail);
    setIntrusionState(decision.behaviors.intrusion.detail);
    setDangerState(unavailableBehaviorSummary());

    if (decision.headline === 'paused') {
      setHeadline('Tạm dừng · luồng camera chưa có khung hình mới');
      setDetail(frameStatusMessage(sample));
      setLevel(sample.status === 'fresh' ? 'safe' : 'warning');
      return;
    }
    const headlines: Record<string, [string, string]> = {
      camera_quality: [
        decision.behaviors.camera_quality.confirmed
          ? 'Cảnh báo: camera không đủ chất lượng'
          : 'Đang xác minh chất lượng camera',
        decision.behaviors.camera_quality.detail,
      ],
      knife_holder: [
        decision.behaviors.knife_holder.confirmed ? 'NGUY HIỂM: Người đang cầm dao' : 'Đang xác minh: người cầm dao',
        decision.behaviors.knife_holder.confirmed
          ? 'Model dao (đã huấn luyện, chưa kiểm chứng trên camera thật) thấy dao gắn với người liên tục đủ thời gian xác nhận.'
          : 'Hệ thống đang đối chiếu qua nhiều khung hình để giảm báo nhầm.',
      ],
      intrusion: [
        `Cảnh báo: ${decision.behaviors.intrusion.detail}`,
        'Điểm chân người đã nằm trong vùng giám sát đủ thời gian xác nhận.',
      ],
      sitting_phone: [
        decision.behaviors.sitting_phone.confirmed ? 'Cảnh báo: ngồi cầm điện thoại' : 'Đang xác minh ngồi cầm điện thoại',
        decision.behaviors.sitting_phone.confirmed
          ? 'Điện thoại đã được ghép với đúng người đang ngồi qua nhiều khung hình liên tiếp.'
          : 'Đang kiểm tra liên tục để tránh nhận nhầm vật thể hoặc người bên cạnh.',
      ],
      crowd: [
        `Cảnh báo: ${decision.behaviors.crowd.detail}`,
        `Mật độ người vượt ngưỡng ${CROWD_PERSON_THRESHOLD} và đã duy trì đủ thời gian xác nhận.`,
      ],
      safe: ['Ổn định · không phát hiện hành vi xấu', 'Hệ thống vẫn đang quét tư thế, điện thoại và hành vi nguy hiểm.'],
    };
    const [title, body] = headlines[decision.headline] ?? headlines.safe;
    setHeadline(title);
    setDetail(body);
    setLevel(decision.level);
  }

  /** Per-stage timings and frame accounting.
   *
   * End-to-end FPS alone cannot tell a slow model from a slow canvas read, and it
   * says nothing about how many of those cycles scored a *new* frame. Reporting
   * decoded vs scored vs repeated vs stale separately is what makes "the detector
   * is keeping up" a checkable claim rather than an impression.
   *
   * Every cycle is recorded; only the text is refreshed about once a second.
   * Sampling the recording as well is what the previous version did, and it left
   * anything that happened between samples — which is where the stalls are —
   * unmeasured. */
  function publishPerformance(cycleStartedAt: number) {
    const now = monotonicNow();
    const stages = stageTimingRef.current;
    perfWindowRef.current.push({
      cycle: now - cycleStartedAt,
      capture: stages.capture,
      quality: stages.quality,
      inference: stages.inference,
      decode: stages.decode,
      decide: stages.decide,
      draw: stages.draw,
    });
    if (now - perfReportedAtRef.current < 1_000) return;
    perfReportedAtRef.current = now;
    const counters = frameCountersRef.current;
    // The verdict leads, because it is the part that needs acting on; the frame
    // accounting follows, because it is the part that explains it.
    setPerfState(
      `${describeBudget(perfWindowRef.current.evaluate())}`
      + ` · khung mới ${counters.decoded}/chấm ${counters.scored}`
      + ` · lặp ${counters.repeated} · đứng hình ${counters.stale} · không dùng được ${counters.unusable}`,
    );
  }

  async function inferenceLoop(video: HTMLVideoElement, generation: number) {
    if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
    const started = monotonicNow();
    if (lastFrameStartedRef.current) {
      setFps(Number((1000 / Math.max(started - lastFrameStartedRef.current, 1)).toFixed(1)));
    }
    lastFrameStartedRef.current = started;
    const reschedule = (delay: number) => {
      publishPerformance(started);
      if (isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
        loopTimerRef.current = window.setTimeout(() => void inferenceLoop(video, generation), delay);
      }
    };

    try {
      const canvas = canvasRef.current;
      const ort = ortRef.current;
      const manifest = manifestRef.current;
      const cocoSession = sessionsRef.current.phone;
      if (!canvas || !ort || !manifest || !cocoSession || !sessionsRef.current.posture) {
        reschedule(250);
        return;
      }

      // --- Is this a new video frame? ---------------------------------------
      // Derived from media progress, never from "this loop ran again": a frozen
      // stream keeps readyState >= 2 on its last decoded frame, and counting
      // cycles let that one frame confirm every temporal rule.
      const presented = videoFrameCallbackRef.current;
      const clock = sampleFrameClock(frameClockRef.current, {
        readyState: video.readyState,
        mediaTime: presented?.mediaTime ?? video.currentTime,
        now: monotonicNow(),
        seeking: video.seeking,
        presentedFrames: presented?.presentedFrames,
      });
      frameClockRef.current = clock.state;
      const sample = clock.sample;
      const counters = frameCountersRef.current;
      if (sample.status === 'fresh') counters.decoded += 1;
      else if (sample.status === 'repeat') counters.repeated += 1;
      else if (sample.status === 'stale') counters.stale += 1;
      else counters.unusable += 1;

      if (sample.status !== 'fresh') {
        // Let the engine see the non-fresh frame so it pauses (repeat) or discards
        // accumulated evidence (stale/unusable) — but run no models: there is
        // nothing new to score, and re-scoring the same pixels is what produced
        // the phantom confirmations in the first place.
        const paused = evaluateFrame(decisionRef.current, buildObservation(sample, {
          quality: { compromised: false, reason: 'ok' },
          people: [], phones: [], knives: [], intrusionTrackIds: [],
        }), DEFAULT_DECISION_OPTIONS);
        decisionRef.current = paused.state;
        if (sample.status === 'stale' || sample.status === 'unusable') resetTemporalTrackers();
        applyDecision(paused.decision, sample);
        context2dOf(canvas)?.clearRect(0, 0, canvas.width, canvas.height);
        reschedule(sample.status === 'unusable' ? 250 : 80);
        return;
      }
      if (sample.discontinuity) resetTemporalTrackers();
      counters.scored += 1;

      const frameWidth = Math.min(960, video.videoWidth || 960);
      const frameHeight = Math.round(frameWidth * (video.videoHeight || 540) / (video.videoWidth || 960));
      if (canvas.width !== frameWidth || canvas.height !== frameHeight) {
        canvas.width = frameWidth;
        canvas.height = frameHeight;
      }
      const context = context2dOf(canvas);
      if (!context) throw new Error('Không khởi tạo được vùng vẽ camera.');

      // The <video> element paints itself on the compositor thread, so the
      // operator keeps seeing full-rate motion no matter how long a cycle
      // takes. The visible canvas therefore carries only the boxes, and the
      // models read from a separate off-screen frame.
      const captureStarted = monotonicNow();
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
      stageTimingRef.current.capture = monotonicNow() - captureStarted;

      // --- Frame quality ----------------------------------------------------
      const qualityStarted = monotonicNow();
      const qualityCanvas = qualityCanvasRef.current || document.createElement('canvas');
      qualityCanvasRef.current = qualityCanvas;
      qualityCanvas.width = 64;
      qualityCanvas.height = 36;
      const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true });
      qualityContext?.drawImage(frameCanvas, 0, 0, qualityCanvas.width, qualityCanvas.height);
      const sampledPixels = qualityContext?.getImageData(0, 0, qualityCanvas.width, qualityCanvas.height).data;
      const frameAnalysis = sampledPixels
        ? analyzeFrameSample(sampledPixels, qualityCanvas.width, qualityCanvas.height, qualityGrayRef.current)
        : null;
      if (frameAnalysis) qualityGrayRef.current = frameAnalysis.grayscale;
      stageTimingRef.current.quality = monotonicNow() - qualityStarted;

      if (frameAnalysis?.compromised) {
        // Hand the engine the quality verdict and nothing else: noise in a dark
        // or glared frame must not reach any behaviour timer.
        const degraded = evaluateFrame(decisionRef.current, buildObservation(sample, {
          quality: { compromised: true, reason: frameAnalysis.reason },
          people: [], phones: [], knives: [], intrusionTrackIds: [],
        }), DEFAULT_DECISION_OPTIONS);
        decisionRef.current = degraded.state;
        resetTemporalTrackers();
        const evidence = buildFrameResult(sample, frameCanvas, frameWidth, frameHeight, []);
        for (const event of degraded.decision.events) deliverEvent(event, evidence);
        applyDecision(degraded.decision, sample);
        setCameraQualityState(`${degraded.decision.behaviors.camera_quality.confirmed ? 'Không đạt' : 'Đang kiểm tra'} · ${cameraQualityMessage(frameAnalysis.reason)}`);
        setDetail(cameraQualityMessage(frameAnalysis.reason));
        context.clearRect(0, 0, frameWidth, frameHeight);
        if (zoneConfigRef.current.enabled) {
          drawIntrusionZone(context, zoneConfigRef.current.polygon, frameWidth, frameHeight, false);
        }
        reschedule(160);
        return;
      }

      // --- One COCO run, two decodes ---------------------------------------
      // `phone` and `posture` resolve to the same session (ensureModel reuses it
      // when the manifest URL matches), so running both specs was two
      // session.run() calls on byte-identical pixels. Decoding the same tensor
      // twice keeps each branch's own allowlist and threshold, which a single
      // combined-allowlist pass would not: the decoder takes an argmax over
      // allowed classes, so "person" would mask the phone candidate.
      const inferenceStarted = monotonicNow();
      const raw = await runSession(ort, cocoSession, manifest.phone, frameCanvas, frameWidth, frameHeight);
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
      stageTimingRef.current.inference = monotonicNow() - inferenceStarted;
      if (!raw) {
        reschedule(250);
        return;
      }
      const decodeStarted = monotonicNow();
      const phoneDetections = decodeDetections(raw, manifest.phone, 'phone', new Set([67]));
      const postureRaw = decodeDetections(raw, manifest.posture, 'posture', new Set([0]));
      stageTimingRef.current.decode = monotonicNow() - decodeStarted;

      const deduped = deduplicatePeople(
        inferCoarsePosture(postureRaw, 2.3, { width: frameWidth, height: frameHeight }),
      );
      const stabilized = stabilizePostureDetections(postureStabilizerRef.current, deduped, sample.captureTime);
      postureStabilizerRef.current = stabilized.state;
      cachedPostureRef.current = stabilized.people;

      if (!phoneDetections.length && sessionsRef.current.phoneFallback && cycleRef.current % 2 === 0) {
        const fallbackRaw = await runModel(
          ort, sessionsRef.current.phoneFallback, manifest.phoneFallback,
          frameCanvas, frameWidth, frameHeight, 'phoneFallback', new Set([0, 67]),
        );
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        const selected = selectClosePhoneFallback(fallbackRaw, frameWidth, frameHeight);
        cachedFallbackRef.current = confirmSpatialDetections(previousFallbackRef.current, selected);
        previousFallbackRef.current = selected;
        fallbackScanAtRef.current = sample.captureTime;
      } else if (phoneDetections.length) {
        cachedFallbackRef.current = [];
        previousFallbackRef.current = [];
        fallbackScanAtRef.current = 0;
      } else if (!freshSpatialDetections(
        previousFallbackRef.current, fallbackScanAtRef.current, sample.captureTime, 1_200,
      ).length) {
        cachedFallbackRef.current = [];
        previousFallbackRef.current = [];
        fallbackScanAtRef.current = 0;
      }

      const freshFallback = freshSpatialDetections(
        cachedFallbackRef.current, fallbackScanAtRef.current, sample.captureTime, 1_200,
      );
      if (freshFallback.length !== cachedFallbackRef.current.length) cachedFallbackRef.current = freshFallback;
      const phones = phoneDetections.length ? phoneDetections : freshFallback;
      const people = cachedPostureRef.current;

      // --- Standalone knife detector (public/models/knife/model.onnx) -------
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
        knifeScanAtRef.current = sample.captureTime;
      } else if (!freshSpatialDetections(
        previousKnifeRef.current, knifeScanAtRef.current, sample.captureTime, 1_500,
      ).length) {
        cachedKnifeRef.current = [];
        previousKnifeRef.current = [];
        knifeScanAtRef.current = 0;
      }
      const freshKnives = freshSpatialDetections(
        cachedKnifeRef.current, knifeScanAtRef.current, sample.captureTime, 1_500,
      );
      if (freshKnives.length !== cachedKnifeRef.current.length) cachedKnifeRef.current = freshKnives;

      // --- Intrusion zone ---------------------------------------------------
      let intrusionTrackIds: readonly number[] = [];
      let intrusionEntries: readonly number[] = [];
      if (zoneConfigRef.current.enabled) {
        const intrusionUpdate = updateIntrusionTracks(
          intrusionTrackerRef.current,
          people,
          zoneConfigRef.current.polygon,
          frameWidth,
          frameHeight,
          sample.captureTime,
        );
        intrusionTrackerRef.current = intrusionUpdate.state;
        intrusionTrackIds = intrusionUpdate.activeTrackIds;
        intrusionEntries = intrusionUpdate.events.map((event) => event.trackId);
      } else {
        intrusionTrackerRef.current = createIntrusionTrackerState();
      }

      // --- Evidence first, decisions second --------------------------------
      // The frame and the boxes drawn on it are frozen before any event exists,
      // so an event can only ever be accompanied by the frame it was decided on.
      const overlay: readonly Detection[] = Object.freeze([...people, ...phones, ...freshKnives]);
      const frameResult = buildFrameResult(sample, frameCanvas, frameWidth, frameHeight, overlay);

      const decideStarted = monotonicNow();
      const evaluated = evaluateFrame(decisionRef.current, buildObservation(sample, {
        quality: { compromised: false, reason: 'ok' },
        people: describePeople(people, postureStabilizerRef.current),
        phones: describePhones(phones, people),
        knives: describeKnives(freshKnives, people),
        intrusionTrackIds,
        intrusionEntries,
      }), DEFAULT_DECISION_OPTIONS);
      decisionRef.current = evaluated.state;
      stageTimingRef.current.decide = monotonicNow() - decideStarted;

      for (const event of evaluated.decision.events) deliverEvent(event, frameResult);
      applyDecision(evaluated.decision, sample);
      setPostureState(describePostureState(people));

      const drawStarted = monotonicNow();
      context.clearRect(0, 0, frameWidth, frameHeight);
      drawDetections(context, [...overlay]);
      if (zoneConfigRef.current.enabled) {
        drawIntrusionZone(context, zoneConfigRef.current.polygon, frameWidth, frameHeight, intrusionTrackIds.length > 0);
      }
      stageTimingRef.current.draw = monotonicNow() - drawStarted;

      reschedule(backendRef.current === 'CPU' ? 350 : 90);
    } catch (reason) {
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
      console.error(reason);
      setError(reason instanceof Error ? reason.message : 'Có lỗi khi xử lý khung hình.');
      // A failed frame is not evidence; drop what was accumulated rather than
      // letting the next good frame continue a run that has a hole in it.
      frameClockRef.current = createFrameClock();
      resetTemporalTrackers();
      reschedule(900);
    }
  }

  function context2dOf(canvas: HTMLCanvasElement) {
    return canvas.getContext('2d');
  }

  function buildObservation(
    sample: FrameSample,
    parts: Pick<FrameObservation, 'quality' | 'people' | 'phones' | 'knives' | 'intrusionTrackIds'>
      & Partial<Pick<FrameObservation, 'intrusionEntries'>>,
  ): FrameObservation {
    return {
      cameraId: activeCameraIdentity().cameraId,
      frame: sample,
      quality: parts.quality,
      people: parts.people,
      phones: parts.phones,
      knives: parts.knives,
      intrusionTrackIds: parts.intrusionTrackIds,
      intrusionEntries: parts.intrusionEntries ?? [],
      zoneEnabled: zoneConfigRef.current.enabled,
      modelVersion: modelHashRef.current.phone
        ? `coco@sha256:${modelHashRef.current.phone.slice(0, 16)}`
        : MODEL_ASSET_VERSION,
      configVersion: DECISION_CONFIG_VERSION,
    };
  }

  function buildFrameResult(
    sample: FrameSample,
    frameCanvas: HTMLCanvasElement,
    width: number,
    height: number,
    detections: readonly Detection[],
  ): FrameResult {
    return {
      sample,
      width,
      height,
      detections,
      thumbnail: renderFrameImage(frameCanvas, detections, EVIDENCE_MAX_WIDTH, 0.72),
      fullFrame: collectFullFramesRef.current
        ? renderFrameImage(frameCanvas, [], Math.max(width, 1), 0.92)
        : undefined,
    };
  }

  function describePostureState(people: readonly Detection[]) {
    if (!people.length) {
      const fusion = fuseCameraWithWifi(0, wifiSampleRef.current);
      return fusion.cameraBlindSpot && wifiSampleRef.current
        ? `Có người ngoài khung · CSI ${Math.round(wifiSampleRef.current.confidence * 100)}%`
        : 'Không thấy người';
    }
    const best = [...people].sort((a, b) => b.score - a.score)[0];
    const posture = postureOf(best);
    const label = posture === 'unknown' ? 'Chưa rõ tư thế' : best.label;
    const agreement = best.trackId === undefined
      ? null
      : postureAgreement(postureStabilizerRef.current, best.trackId);
    // Two different numbers, reported as two different numbers: how sure the
    // detector is a person is there, and how consistent that person's posture has
    // been. The old UI printed the detection score as if it were the posture's.
    const certainty = agreement && agreement.observations > 0
      ? ` · tư thế ${Math.round(agreement.agreement * 100)}% nhất quán`
      : '';
    return `${label} · người ${Math.round(best.score * 100)}%${certainty}`;
  }


  function clearHistory() {
    historyMutationRef.current += 1;
    setHistory([]);
    clipStoreRef.current = [];
    void clearLocalClips().catch(() => {});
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
                  onChange={(event) => persistEvidenceCollection(event.target.checked)}
                />
                {' '}
                {collectFullFrames ? `Bật · giữ tối đa ${EVIDENCE_FULL_FRAME_LIMIT} ảnh gần nhất` : 'Tắt · chỉ giữ ảnh thu nhỏ'}
              </strong>
            </label>
            <div className="notice">{loadingText}</div>
          </div>

          <div className="rules-panel">
            <div className="rules-heading"><div><p className="eyebrow">QUY TẮC THỰC TẾ</p><h2>Khả năng hiện tại</h2></div><span>TRẠNG THÁI THẬT</span></div>
            <div className="rule-chips">
              <span>Ngồi cầm điện thoại</span><span>Dao · detector riêng</span>
              <span>Đấm / tát / bạo lực · không khả dụng</span><span>Cầm vũ khí · không khả dụng</span>
              <span>Che mặt · chưa có detector</span><span>Đông người ≥ {CROWD_PERSON_THRESHOLD}</span>
              <span>Camera bị che / lóa</span><span>Xâm nhập vùng cấm</span><span>Vùng mù CSI</span><span>Mất camera</span>
            </div>
            <p>Hệ thống không tạo cảnh báo cho hành vi chưa có model production hợp lệ.</p>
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
                <div>
                  <strong>{item.label}</strong>
                  <time>{item.time}</time>
                  {item.clip && (
                    <button
                      type="button"
                      className="clip-save"
                      // The card itself opens the evidence image; this button is
                      // inside it and must not do both.
                      onClick={(clickEvent) => { clickEvent.stopPropagation(); void saveClip(item); }}
                    >
                      Tải {Math.round((item.clip.endMs - item.clip.startMs) / 1000)} giây video
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-history">
            {historyNotice || 'Chưa có cảnh báo nào trên trình duyệt này.'}
          </div>
        )}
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
