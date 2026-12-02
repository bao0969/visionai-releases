'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { openedWebcamIdentity, type CameraIdentity } from './camera-identity';
import { createNativeHlsPlayer } from './native-hls';
import { releaseCameraRun } from './camera-run-ownership';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { createHlsDiagnostics, describeHlsDiagnostics, recordHlsIssue } from './hls-diagnostics';
import type * as Ort from 'onnxruntime-web';
import {
  confirmAcrossScans,
  confirmSpatialDetections,
  createModelSession,
  createScanConfirmationState,
  decodeDetections,
  fetchModelBytes,
  probeSessionShape,
  releaseSessions,
  deduplicatePeople,
  filterDeskPeople,
  drawDetections,
  dropPhonesOnKnives,
  filterKnifeDetections,
  freshSpatialDetections,
  InferenceTimeoutError,
  inferCoarsePosture,
  loadManifest,
  loadOrt,
  MODEL_ASSET_VERSION,
  postureOf,
  runModel,
  runSession,
  selectClosePhoneFallback,
  webGpuAdapterAvailable,
  withInferenceTimeout,
  type Detection,
  type ModelKey,
  type ModelManifest,
  type OrtSession,
} from './vision';
import {
  createPostureStabilizerState,
  describePostureTracks,
  postureAgreement,
  stabilizePostureDetections,
} from '../lib/ai/posture-stabilizer.ts';
// Shared with the replay harness so a benchmark cannot grade evidence
// differently from the live loop.
import { KnifeWorkerClient, type KnifeDiagnostics } from './knife-client';
import {
  createPhoneVerifierLifecycle,
  PhoneVerifierCancelledError,
  PhoneVerifierTimeoutError,
  verifyPhones,
} from './phone-verifier';
import { describeKnifeState } from './knife-worker-policy';
import { planKnifeRegions } from './knife-regions';
import {
  createKnifeFunnel,
  describeKnifeFunnel,
  describeLastKnifeScan,
  recordKnifeScan,
} from './knife-funnel';
import {
  captureReviewFrame,
  describeReviewFrameOutcome,
  reviewFrameFileName,
  reviewFrameOutcome,
} from './review-capture';
import { PoseClient } from './pose-client';
import { ACTION_SHADOW_POSE_INTERVAL_MS, ActionShadowClient, type ActionTrialSnapshot } from './action-shadow-client';
import ActionTrialPanel from './action-trial-panel';
import KnownPeoplePanel, { type KnownPersonSummary } from './known-people-panel';
import MessengerPanel from './messenger-panel';
import { FaceIdentityClient, identityOverlay, planFaceTargets } from './face-client';
import { describeIdentity, isRecognised, type KnownPerson } from '../lib/ai/person-identity.ts';
import { captureEnrollmentVideo } from './enrollment-video';
import { planBodyTargets } from './reid-client';
import { trackedIds } from '../lib/ai/person-tracker.ts';
import { FAST_DROP_IDLE, FastDropCheck, nextFastDropView, type FastDropView } from '../lib/ai/fast-drop-check.ts';
import { actionTrialOverlay } from './action-trial-overlay';
import { confirmedFallAlert, type FallAlert } from './fall-alert';
import { ACTION_SHADOW_MODEL } from './pose-assets';
import { FALL_ALERT_STORAGE_KEY, fallTrialAlert, newFallEvents, type DeliverableEvent } from './web-fall-alert';
import FaceRecognitionPanel from './face-recognition-panel';
import { useFaceRecognition } from './use-face-recognition';
import { selectPoseTargets } from './pose-shadow';
import { describeKnives, describePeople, describePhones } from '../lib/ai/observation.ts';
import {
  createDecisionState,
  DEFAULT_DECISION_OPTIONS,
  sittingPhoneBanner,
  evaluateFrame,
  resetTemporal,
  type BehaviorEvent,
  type FrameObservation,
} from '../lib/ai/decision-engine.ts';
import {
  browserDeliveryEnvironment,
  deliverAlert,
  startAlertNotification,
  withDeadline,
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
  isInferenceRunCurrent,
} from './behavior';
import { fuseCameraWithWifi, type WifiSensingSample } from './wifi-sensing';
import { useWifiSensing } from './use-wifi-sensing';
import { buildReviewedDatasetJsonl, updateAlertFeedback } from './alert-feedback';
import { describeObjectPredictions } from './active-learning';
import { rejectionsFromAlerts, summarizeRejections, type OperatorRejection } from '../lib/ai-review/feedback-signals';
import { useActiveLearning } from './use-active-learning';
import { useModelLab } from './use-model-lab';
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
import AlertHistoryPanel from './alert-history-panel';
import EvidenceLightbox from './evidence-lightbox';
import type { AlertRecord, EventEvidence } from './alert-record';
import { formatAlertTime } from '../electron/alert-time';
import { isCameraPhotoAlert } from '../lib/camera-alert-policy';
import type { MessengerOutboxStatus } from '../lib/messenger-outbox';
import CameraControls, { webcamName } from './camera-controls';
import RtspCameraPanel from './rtsp-camera-panel';
import SystemStatePanel, { type DeliveryState, type SignalLevel } from './system-state-panel';
import CapabilityRulesPanel from './capability-rules-panel';
import IntrusionZonePanel, { type ZoneDraft } from './intrusion-zone-panel';
import WifiSensingPanel from './wifi-sensing-panel';
import type { VideoSource } from './camera-source';
import { describeCameraStartFailure } from './camera-start-failure';
import { isAppleMobileWebKit, isWasmMemoryRefusal } from './apple-mobile';
import { desktopErrorMessage } from './desktop-error';
import { holdScreenAwake } from './screen-wake-lock';
import { InPageKnifeTransport, IN_PAGE_KNIFE_INTERVAL_MS, IN_PAGE_KNIFE_MAX_REGIONS } from './knife-inpage';
import {
  createPhoneTileState,
  heldPhoneTileDetections,
  isPhoneOrTablet,
  mapTileDetections,
  phoneTiles,
  phoneTileToScan,
  recordPhoneTileScan,
  type PhoneTile,
} from './phone-tiles';
import { useRuntimeTelemetry } from './use-runtime-telemetry';
import { DISABLED_RUNTIME_FEATURE_LABELS, RUNTIME_FEATURES } from './runtime-features';
import { clearRecoveredFrameError, operatorFrameError, operatorMessage } from './inference-error';
import {
  describeStartFailure,
  planInferenceRecovery,
} from './inference-health';
import {
  isOverlayStale,
  OVERLAY_WATCHDOG_INTERVAL_MS,
} from './overlay-lifetime';
import {
  createHlsStallBurstState,
  hlsFatalKind,
  imouLiveEndpoint,
  imouSourceRetryDelay,
  IMOU_SOURCE_RETRY_MS,
  isStreamStalled,
  MAX_HLS_RECOVERY_ATTEMPTS,
  planHlsRecovery,
  readImouLiveAnswer,
  recordHlsShortStall,
  shouldFallBackToSd,
  STREAM_STALL_RECOVERY_MS,
  type HlsFatalKind,
} from './hls-recovery';
import { hlsCatchUpPosition } from './live-edge-policy';
import { lazyFrameImage, NO_FRAME_IMAGE } from './frame-evidence';
import {
  mayRememberWebcam, parseWebcamChoice, pickWebcamChoice, serializeWebcamChoice, WEBCAM_CHOICE_KEY,
  type WebcamChoiceReason,
} from './webcam-choice';
import { createOrtLock, lockedRun } from './ort-lock';
import { describeMonitorStatus } from './monitor-status';

/** Longest a frame may wait for the shared runtime before it counts as wedged.
 * Covers a legitimate optional model create/probe (WebGPU shader compile) with
 * room to spare; well beyond it the runtime is stuck, not busy. */
const RUNTIME_LOCK_WAIT_MS = 15_000;

const DESK_CAMERA_KEY = 'visionai.deskCamera.v1';

// Stability mode keeps these panels off by default, and the flags are only read
// at runtime, so a static import shipped their code to every dashboard load.
// Each is fetched only when its flag renders it.
const VideoSearchPanel = dynamic(() => import('./video-search-panel'), { ssr: false });
const VoiceAiPanel = dynamic(() => import('./voice-ai-panel'), { ssr: false });
const AiReviewPanel = dynamic(() => import('./ai-review-panel'), { ssr: false });
const ModelLabPanel = dynamic(() => import('./model-lab-panel'), { ssr: false });

/** The frame an event was decided on, with its detections frozen. */
type FrameResult = Readonly<{
  sample: FrameSample;
  width: number;
  height: number;
  detections: readonly Detection[];
  /** Small JPEG for the operator's list. Never the review artefact. Encoded
   * on first call, and only while the frame canvas still holds this frame. */
  thumbnail: () => string | undefined;
  datedThumbnail: (stamp: string) => string | undefined;
  /** Full-resolution crop-free capture, only when the operator opted in. */
  fullFrame: () => string | undefined;
}>;
type HlsInstance = {
  readonly liveSyncPosition?: number | null;
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  destroy(): void;
  /** Resume loading the source the player already holds. */
  startLoad(): void;
  /** Rebuild the player's buffers in place after a decode failure. */
  recoverMediaError(): void;
};
type HlsConstructor = {
  isSupported(): boolean;
  Events: { MANIFEST_PARSED: string; ERROR: string; FRAG_BUFFERED: string };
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
const DECISION_CONFIG_VERSION = '2026-10-03-r1';
// Surveillance is worth little if it shows the past, so trade smoothness for
// recency: tolerate a few seconds of drift, then jump back to within one
// segment of the live edge.
const LIVE_EDGE_MAX_DRIFT_S = 6;
const LIVE_EDGE_TARGET_S = 2;
const LIVE_EDGE_CHECK_MS = 2_000;
// The authenticated Imou media ticket expires after five minutes. Refresh the
// HLS source first so the player never has to wait for a 12-second stall.
const IMOU_TICKET_REFRESH_MS = 4 * 60_000;
/** How often a paused-but-playable video is re-offered to play(). The edge
 * listeners in keepPlaying() can both be spent while the element stays paused,
 * so this is the level check that gets it running again. */
const RESUME_CHECK_MS = 2_000;
const monotonicNow = () => performance.now();

let hlsLoader: Promise<HlsConstructor> | null = null;

/** The one hls.js build the dashboard runs, pinned by content. The UMD file is
 * used rather than an npm import because only it carries the transmux worker;
 * the ES module build would remux on the main thread, next to inference. The
 * hash is of hls.js 1.6.15's dist/hls.min.js, identical on jsDelivr and in the
 * npm tarball: a changed or substituted file is refused, never executed. */
const HLS_SCRIPT = Object.freeze({
  src: 'https://cdn.jsdelivr.net/npm/hls.js@1.6.15/dist/hls.min.js',
  integrity: 'sha384-iZBI1/lW9u8FcBjxuQ8nPTsU7TXhZNtzkV8H3gQHSTgz+VYQoKWqGlBHqhO84alJ',
});

function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLoader) return hlsLoader;
  hlsLoader = new Promise<HlsConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = HLS_SCRIPT.src;
    script.integrity = HLS_SCRIPT.integrity;
    // SRI on a cross-origin script needs a CORS fetch; jsDelivr allows any origin.
    script.crossOrigin = 'anonymous';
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

/** The knife worker's raw health, as one line: is it running, how often does it
 * answer, how long does it take, and how much is being dropped or discarded.
 *
 * These separate the three things that all look like "no knife alert": the
 * detector never ran, it ran and saw nothing, or it saw something the
 * association or the confirmation window then rejected. */
function describeKnifeDiagnostics(diagnostics: KnifeDiagnostics | null): string {
  if (!diagnostics) return 'tắt';
  if (diagnostics.status !== 'ready') {
    return `${diagnostics.status}${diagnostics.lastError ? ` (${diagnostics.lastError.slice(0, 60)})` : ''}`;
  }
  const latency = diagnostics.p50LatencyMs === null
    ? 'chưa đo'
    : `p50 ${diagnostics.p50LatencyMs}ms/p95 ${diagnostics.p95LatencyMs}ms`;
  const perRun = diagnostics.p50RunMs === null ? '' : ` (${diagnostics.lastRegions} vùng, ${diagnostics.p50RunMs}ms/vùng)`;
  return `${diagnostics.backend ?? '?'} · chạy ${diagnostics.inferences} · ${latency}${perRun}`
    + ` · bỏ ${diagnostics.droppedBusy} · cũ ${diagnostics.staleGeneration + diagnostics.staleFrame}`
    + ` · lỗi ${diagnostics.errors}/restart ${diagnostics.restarts}`;
}

/** Reset counts as one readable line: total, then the causes that produced it.
 * A total on its own cannot be acted on; the breakdown names the call site. */
function describeTrackerResets(resets: {
  count: number;
  byReason: Partial<Record<TrackerResetReason, number>>;
  lastReason: TrackerResetReason | null;
}): string {
  if (!resets.count) return '0';
  const causes = Object.entries(resets.byReason)
    .sort((left, right) => (right[1] ?? 0) - (left[1] ?? 0))
    .map(([reason, count]) => `${reason}:${count}`)
    .join(',');
  return `${resets.count} (${causes})`;
}

/** The four places temporal evidence is discarded, named after what happened
 * rather than after what was thrown away. */
type TrackerResetReason =
  /** The frame clock says media stopped advancing. */
  | 'STREAM_STALLED'
  /** The browser suspended playback while the page was hidden or paused. */
  | 'PLAYBACK_SUSPENDED'
  /** A seek, a reconnect, or the first frame after a stall: new timeline. */
  | 'FRAME_DISCONTINUITY'
  /** The frame is too dark, glared or blocked to score. */
  | 'QUALITY_DEGRADED'
  /** The inference engine threw on this frame. */
  | 'INFERENCE_FAILED';

export default function Home() {
  const router = useRouter();
  const wifi = useWifiSensing(RUNTIME_FEATURES.wifiSensing);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const facePanelRef = useRef<HTMLDetailsElement>(null);
  const knownPeoplePanelRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeCameraRef = useRef<CameraIdentity | null>(null);
  const latestFpsRef = useRef(0);
  const hlsRef = useRef<HlsInstance | null>(null);
  const liveEdgeTimerRef = useRef<number | null>(null);
  const hlsRecoveryTimerRef = useRef<number | null>(null);
  const hlsTicketTimerRef = useRef<number | null>(null);
  /** When the overlay was last redrawn, so a watchdog outside the loop can tell
   * whether what is on screen still describes the video underneath it. */
  const overlayDrawnAtRef = useRef(0);
  /** Consecutive frames that threw, and whether this run has already rebuilt
   * its sessions. A corrupt WASM heap fails every frame identically, so the
   * count is what separates a broken engine from an unlucky frame. */
  /** Tracker resets, counted by cause. Named for the four places that actually
   * throw temporal evidence away, so a count points at a call site rather than
   * at a category someone has to go and map back to the code. */
  const trackerResetsRef = useRef<{
    count: number;
    byReason: Partial<Record<TrackerResetReason, number>>;
    lastReason: TrackerResetReason | null;
    lastAt: number;
  }>({ count: 0, byReason: {}, lastReason: null, lastAt: 0 });
  /** True while the temporal trackers hold nothing worth discarding. Lets a
   * repeated reset be recognised as the no-op it is. */
  const trackersClearedRef = useRef(true);
  const inferenceFailuresRef = useRef(0);
  const frameErrorRef = useRef<string | null>(null);
  const inferenceRebuiltRef = useRef(false);
  /** Set when the WebGPU path has already produced a fault this session, so the
   * rebuild does not hand the same backend back to the same problem. */
  const webGpuDisabledRef = useRef(false);
  /** A timed-out native inference is still running: retrying it or releasing
   * its session can corrupt the shared runtime. Only a fresh document is safe. */
  const inferenceQuarantinedRef = useRef(false);
  /** Shared by both ways a stream dies — a fatal player error and a stall the
   * player never reports — so one outage cannot spend the budget twice. */
  const hlsRecoveryAttemptRef = useRef(0);
  /** The server said the camera itself is offline or asleep; refreshes back off. */
  const imouCameraUnavailableRef = useRef(false);
  /** Quality of the Imou source now loaded. Once HD has failed to decode here,
   * the page asks for SD for the rest of its life. */
  const imouQualityRef = useRef<'hd' | 'sd'>('sd');
  const imouForceSdRef = useRef(false);
  const hlsDiagnosticsRef = useRef(createHlsDiagnostics());
  const hlsRecoveryPendingRef = useRef(false);
  const hlsStallBurstRef = useRef(createHlsStallBurstState(0));
  const frameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /** Replaced every time the frame canvas is redrawn, so evidence built from
   * one frame can tell when the canvas no longer holds it. */
  const frameCanvasDrawRef = useRef<object>({});
  const resumeCleanupRef = useRef<(() => void) | null>(null);
  const rtspSessionRef = useRef<RtspSession | null>(null);
  const sessionsRef = useRef<Partial<Record<ModelKey, OrtSession>>>({});
  const modelLoadFailedRef = useRef<Partial<Record<ModelKey, boolean>>>({});
  // Sole owner of phone-verifier teardown: every session is released exactly once,
  // never under a run still executing, and a timed-out run turns the verifier off
  // for this document (people, phones and knives keep running without it).
  // Every create/probe/run/release of the main runtime takes turns (see app/ort-lock.ts).
  const ortLockRef = useRef(createOrtLock());
  const phoneVerifierLifecycleRef = useRef(createPhoneVerifierLifecycle(
    (session) => ortLockRef.current.run(() => releaseSessions([session])),
  ));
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
  // Display-only "may have fallen, check" hint from box motion (lib/ai/fast-drop-check.ts).
  const fastDropRef = useRef(new FastDropCheck());
  const postureStabilizerRef = useRef(createPostureStabilizerState());
  const frameClockRef = useRef(createFrameClock());
  const decisionRef = useRef(createDecisionState());
  const videoFrameCallbackRef = useRef<{ handle: number; presentedFrames: number | null; mediaTime: number | null } | null>(null);
  const cachedFallbackRef = useRef<Detection[]>([]);
  const previousFallbackRef = useRef<Detection[]>([]);
  const fallbackScanAtRef = useRef(0);
  /** Knife boxes confirmed across worker scans; see confirmAcrossScans(). */
  const knifeScanRef = useRef(createScanConfirmationState());
  /** The knife detector, in its own WASM worker. Never loaded into the page's
   * WebGPU runtime: measured, that corrupts the shared heap and kills every
   * other detector. See app/knife-worker.ts. */
  const knifeClientRef = useRef<KnifeWorkerClient | null>(null);
  /** The video at its own resolution, drawn only on frames the knife worker
   * will take. The scored frame is capped at 960 px wide; person crops for the
   * knife scan are cut from this instead when the stream is larger. */
  const knifeSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const phoneTileCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const phoneTileRef = useRef(createPhoneTileState());
  /** Which knife gate each scan of this run reached; see app/knife-funnel.ts. */
  const knifeFunnelRef = useRef(createKnifeFunnel());
  /** MediaPipe pose in its own CPU worker. Its fresh verdict about a tracked
   * person is preferred over the box heuristic (lib/ai/posture-fusion.ts); with
   * no fresh verdict the box decides. See app/pose-client.ts. */
  const poseClientRef = useRef<PoseClient | null>(null);
  /** Fight/fall scoring of the pose skeletons when NEXT_PUBLIC_VISIONAI_ACTION_SHADOW
   * is on. Counts and shows; never alerts. See lib/ai/action-shadow.ts. */
  const actionShadowRef = useRef<ActionShadowClient | null>(null);
  const fallAlertEpisodeRef = useRef(0);
  const webFallCursorRef = useRef({ count: 0 });
  // Known-person recognition (face, then clothing). The monitoring client runs
  // only while the camera does and someone is enrolled; enrolment captures use
  // whichever client exists, or a standalone one.
  const faceClientRef = useRef<FaceIdentityClient | null>(null);
  /** Tracked people of the latest processed frame (frame pixels), for enrolment video. */
  const latestPeopleRef = useRef<{ captureTime: number; frameWidth: number; frameHeight: number; people: readonly { trackId?: number; x1: number; y1: number; x2: number; y2: number }[] } | null>(null);
  const enrollClientRef = useRef<FaceIdentityClient | null>(null);
  const knownPeopleRef = useRef<KnownPerson[]>([]);
  /** Whether the worker produced a result for the frame just scored. Drives the
   * difference between "no knife found" and "nobody looked". */
  const knifeAssessedRef = useRef(false);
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
  const lastFrameAtRef = useRef<number | null>(null);
  const rtspReconnectingRef = useRef(false);
  const reconnectCountRef = useRef(0);
  const rtspFailuresRef = useRef(0);
  const ffmpegFailuresRef = useRef(0);
  const modelLoadStartedAtRef = useRef<number | null>(null);
  const modelLoadDurationMsRef = useRef<number | null>(null);

  const [running, setRunning] = useState(false);
  const faceRecognition = useFaceRecognition(running, videoRef);
  const { clearLive: clearFaceLive, clearBody: clearFaceBody } = faceRecognition;
  const fallNotificationRef = useRef(false);
  const [fallNotifications, setFallNotifications] = useState(false);
  const [fallPreview, setFallPreview] = useState(false);
  const [fallModelV2, setFallModelV2] = useState(false);
  useEffect(() => {
    let saved = false;
    try { saved = window.localStorage.getItem(FALL_ALERT_STORAGE_KEY) === 'on'; } catch { /* default off */ }
    if (!saved) return;
    fallNotificationRef.current = true;
    queueMicrotask(() => setFallNotifications(true));
  }, []);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('Model chỉ tải khi bạn bật camera');
  const [backend, setBackend] = useState('Chưa khởi động');
  const [loadedModels, setLoadedModels] = useState(0);
  const [totalModels, setTotalModels] = useState<number | null>(null);
  const [fps, setFps] = useState(0);
  const [phoneState, setPhoneState] = useState('Chưa quét');
  const [postureState, setPostureState] = useState('Chưa quét');
  const [fastDropView, setFastDropView] = useState<FastDropView>(FAST_DROP_IDLE);
  // The unavailable-behaviour summary, not 'An toàn': before a camera has run
  // nothing has looked, and the idle dashboard must not read as an all-clear.
  const [dangerState, setDangerState] = useState(unavailableBehaviorSummary);
  // 'Chưa quét', not 'Không phát hiện': before a camera has run, nothing has
  // looked for a knife, and an idle dashboard must not read as an all-clear.
  const [knifeState, setKnifeState] = useState('Chưa quét');
  const [cameraQualityState, setCameraQualityState] = useState('Chưa quét');
  const [modelRegistryState, setModelRegistryState] = useState('Chưa đọc manifest');
  const [perfState, setPerfState] = useState('Chưa đo');
  const [poseShadowState, setPoseShadowState] = useState('Không chạy');
  const [actionShadowState, setActionShadowState] = useState<string | null>(null);
  const [actionTrialEnabled, setActionTrialEnabled] = useState(RUNTIME_FEATURES.actionShadow);
  const [knownPeople, setKnownPeople] = useState<KnownPersonSummary[]>([]);
  const [faceState, setFaceState] = useState('Chưa đăng ký ai');
  const [actionTrialSnapshot, setActionTrialSnapshot] = useState<ActionTrialSnapshot | null>(null);
  // No camera yet means no evidence either way, so the idle copy concludes nothing.
  const [headline, setHeadline] = useState('Camera chưa hoạt động');
  const [detail, setDetail] = useState('Chưa có hình ảnh nên chưa kết luận được an toàn hay bất thường.');
  const [level, setLevel] = useState<SignalLevel>('idle');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AlertRecord[]>([]);
  const messengerStatusRef = useRef(new Map<string, NonNullable<AlertRecord['notification']>>());
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL !== '1') return;
    const lifetime = new AbortController();
    let busy = false;
    async function retryMessenger() {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch('/api/alerts/notify', {
          method: 'PUT', credentials: 'same-origin',
          signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
        });
        if (!response.ok || lifetime.signal.aborted) return;
        const { deliveries } = await response.json() as { deliveries: MessengerOutboxStatus[] };
        if (!deliveries.length || lifetime.signal.aborted) return;
        const byId = new Map(deliveries.map(({ id, ...notification }) => [id, notification]));
        messengerStatusRef.current = byId;
        setHistory((previous) => {
          let changed = false;
          const next = previous.map((entry) => {
            const update = byId.get(entry.id);
            if (!update || (entry.notification?.sent === update.sent
              && entry.notification?.error === update.error && Boolean(entry.notification?.queued) === update.queued)) return entry;
            changed = true;
            return { ...entry, notification: update };
          });
          return changed ? next : previous;
        });
      } catch {
        // The next poll resumes from disk after the loopback server responds again.
      } finally {
        busy = false;
      }
    }
    void retryMessenger();
    const timer = window.setInterval(retryMessenger, 15_000);
    window.addEventListener('online', retryMessenger);
    return () => {
      lifetime.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', retryMessenger);
    };
  }, []);
  // Empty because nothing happened, or empty because the server could not read
  // the store? Those look identical in the list, and showing "chưa có cảnh báo"
  // over a broken backend tells the operator the opposite of the truth.
  const [historyNotice, setHistoryNotice] = useState('');
  const [captureNotice, setCaptureNotice] = useState('');
  const [reviewDownload, setReviewDownload] = useState<{ url: string; name: string } | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  // Why the selected webcam was selected; only some reasons may be remembered.
  const webcamChoiceReasonRef = useRef<WebcamChoiceReason>('none');
  // Explicit operator setting: the webcam sits on the desk facing a seated person.
  // Default on for the webcam source (a laptop/desk camera); a room-view USB camera
  // turns it off. It gates the desk posture rule and the edge-box filter only.
  const [deskCamera, setDeskCamera] = useState(true);
  const deskCameraRef = useRef(true);
  const [videoSource, setVideoSource] = useState<VideoSource>('webcam');
  /** Active-learning dataset collection. A side channel: nothing below reads
   * its result, and nothing it does can fail a frame. Experimental, and not
   * part of production detection. */
  const activeLearning = useActiveLearning(RUNTIME_FEATURES.activeLearning);
  /** Model lab: reads training jobs and candidates. Read-mostly, and there is
   * no action here that could reach the production model. */
  const modelLab = useModelLab(RUNTIME_FEATURES.modelLab);
  /** Alerts the operator has marked wrong, in the shape the selector needs.
   *
   * Held in a ref because the inference loop is scheduled: a closure created on
   * an earlier render would keep reading the history as it was then, and the
   * rejection an operator made a minute ago is exactly the one that matters. */
  const rejectionsRef = useRef<readonly OperatorRejection[]>([]);
  // Derived when the history changes, never per frame. `summarizeRejections` in
  // the loop then only has to window and count a short list.
  useEffect(() => { rejectionsRef.current = rejectionsFromAlerts(history); }, [history]);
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
  // A frozen stream keeps `running` true; this is what lets the header say so.
  const [feedStalled, setFeedStalled] = useState(false);
  const [deliveryState, setDeliveryState] = useState<DeliveryState>(
    { pending: 0, failed: 0, lastError: null },
  );
  // Off by default: a full-resolution frame per event is the only artefact a
  // reviewer can re-score, and also personal data. Retention is bounded by
  // EVIDENCE_FULL_FRAME_LIMIT so enabling it cannot grow without limit.
  const [collectFullFrames, setCollectFullFrames] = useState(false);
  const collectFullFramesRef = useRef(false);
  const historyMutationRef = useRef(0);
  const historyPersistenceRef = useRef<Promise<void>>(Promise.resolve());

  useRuntimeTelemetry(isDesktop ? 'electron' : 'browser', () => {
    const performance = perfWindowRef.current.evaluate();
    const inference = performance.samples
      ? {
          p50: performance.stages.inference.p50,
          p95: performance.stages.inference.p95,
          samples: performance.samples,
        }
      : null;
    const normalizedBackend = backendRef.current.toLowerCase();
    const detectorBackend = normalizedBackend.includes('webgpu')
      ? 'webgpu'
      : normalizedBackend.includes('wasm')
        ? 'wasm'
        : normalizedBackend === 'cpu'
          ? 'cpu'
          : 'unknown';
    const counters = frameCountersRef.current;
    return {
      cameraSource: videoSource,
      cameraState: rtspReconnectingRef.current
        ? 'reconnecting'
        : startingRef.current
          ? 'connecting'
          : runningRef.current
            ? 'connected'
            : error
              ? 'error'
              : 'stopped',
      lastFrameAt: lastFrameAtRef.current,
      fps: Number.isFinite(fps) ? fps : null,
      inferenceFps: Number.isFinite(fps) ? fps : null,
      inferenceLatency: inference,
      detectorBackend,
      modelLoadStatus: loading ? 'loading' : loadedModels ? 'ready' : error ? 'error' : 'idle',
      modelLoadDurationMs: modelLoadDurationMsRef.current,
      droppedFrames: counters.repeated + counters.stale + counters.unusable,
      reconnectCount: reconnectCountRef.current,
      rtspFailures: rtspFailuresRef.current,
      ffmpegFailures: ffmpegFailuresRef.current,
      alertPipelineLatency: null,
      telegramDeliveryFailures: deliveryState.failed,
      appVersion: null,
    };
  });

  function persistHistory(operation: () => Promise<unknown>) {
    historyPersistenceRef.current = historyPersistenceRef.current.then(operation).then(
      () => undefined,
      () => undefined,
    );
  }

  useEffect(() => {
    const videoForCleanup = videoRef.current;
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
          setHistory(restored.map((item) => {
            const notification = messengerStatusRef.current.get(item.id);
            return notification ? { ...item, notification } : item;
          }));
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
    // Created once per component; captured so the cleanup uses the same owner.
    const verifierLifecycle = phoneVerifierLifecycleRef.current;
    const ortLock = ortLockRef.current;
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
      if (hlsRecoveryTimerRef.current !== null) window.clearTimeout(hlsRecoveryTimerRef.current);
      if (hlsTicketTimerRef.current !== null) window.clearTimeout(hlsTicketTimerRef.current);
      resumeCleanupRef.current?.();
      hlsRef.current?.destroy();
      void rtspSessionRef.current?.stop();
      const video = videoForCleanup;
      if (video) { video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load(); }
      // Only stopCamera() used to free the inference sessions, and unmounting is
      // not stopping: logging out or navigating away with models loaded left
      // every WASM/WebGPU heap and its weights alive for the rest of the tab.
      const verifierSession = sessionsRef.current.phoneVerifier;
      const sessions = Object.values(sessionsRef.current).filter((session) => session !== verifierSession);
      sessionsRef.current = {};
      modelHashRef.current = {};
      void ortLock.run(() => releaseSessions(sessions));
      if (verifierSession) verifierLifecycle.retire(verifierSession);
    };
  }, []);

  useEffect(() => {
    // A board posting over Wi-Fi is the same real sensor as one on USB; only the
    // simulation must never reach the camera fusion.
    wifiSampleRef.current = wifi.mode === 'live' || wifi.mode === 'remote' ? wifi.sample : null;
  }, [wifi.mode, wifi.sample]);

  // A phone that locks its screen stops its camera; keep it on while monitoring.
  useEffect(() => (running ? holdScreenAwake(document, navigator.wakeLock) : undefined), [running]);

  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.enumerateDevices) return;
    const refresh = () => void refreshCameras();
    refresh();
    mediaDevices.addEventListener?.('devicechange', refresh);
    // Granting camera permission (prompt or address bar) reveals the real names
    // and ids; refresh so the picker shows them without a reload.
    let cameraPermission: PermissionStatus | null = null;
    let disposed = false;
    void navigator.permissions?.query({ name: 'camera' as PermissionName }).then((status) => {
      if (disposed) return;
      cameraPermission = status;
      status.addEventListener('change', refresh);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      mediaDevices.removeEventListener?.('devicechange', refresh);
      cameraPermission?.removeEventListener('change', refresh);
    };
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

  useEffect(() => {
    // Restored after mount, like the other saved settings, so the server render
    // and the first client render agree.
    const restore = window.setTimeout(() => {
      try {
        const stored = localStorage.getItem(DESK_CAMERA_KEY);
        if (stored === '0' || stored === '1') {
          deskCameraRef.current = stored === '1';
          setDeskCamera(stored === '1');
        }
      } catch {
        // Storage unavailable: keep the default.
      }
    }, 0);
    return () => window.clearTimeout(restore);
  }, []);

  function changeDeskCamera(enabled: boolean) {
    deskCameraRef.current = enabled;
    setDeskCamera(enabled);
    try {
      localStorage.setItem(DESK_CAMERA_KEY, enabled ? '1' : '0');
    } catch {
      // A convenience only.
    }
  }

  async function refreshCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((item) => item.kind === 'videoinput');
      setCameras(devices);
      let remembered: ReturnType<typeof parseWebcamChoice> = null;
      try {
        remembered = parseWebcamChoice(localStorage.getItem(WEBCAM_CHOICE_KEY));
      } catch {
        // Storage can be unavailable (privacy mode); fall back to the device list.
      }
      setSelectedCameraId((current) => {
        const choice = pickWebcamChoice(devices, current, remembered);
        if (choice.reason !== 'current') webcamChoiceReasonRef.current = choice.reason;
        return choice.deviceId;
      });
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
      setRtspError(desktopErrorMessage(reason, 'Không thêm được camera.'));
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
      setRtspError(desktopErrorMessage(reason, 'Không xóa được camera.'));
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
      setRtspError(desktopErrorMessage(reason, 'Không quét được camera ONVIF.'));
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
      setRtspError(desktopErrorMessage(reason, 'Không thêm được camera ONVIF.'));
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
      setRtspError(desktopErrorMessage(reason, 'Không kiểm tra được camera.'));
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
    stamp?: string,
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
    if (stamp) {
      const fontSize = Math.max(12, Math.round(width * 0.037));
      const padding = Math.max(4, Math.round(fontSize * 0.45));
      context.font = `600 ${fontSize}px system-ui, sans-serif`;
      context.textBaseline = 'middle';
      const boxHeight = fontSize + padding * 2;
      const boxWidth = Math.min(width, Math.ceil(context.measureText(stamp).width) + padding * 2);
      const y = Math.max(0, height - boxHeight);
      context.fillStyle = 'rgba(0, 0, 0, 0.86)';
      context.fillRect(0, y, boxWidth, boxHeight);
      context.fillStyle = '#fff';
      context.fillText(stamp, padding, y + boxHeight / 2, Math.max(1, boxWidth - padding * 2));
    }
    try {
      return snapshot.toDataURL('image/jpeg', quality);
    } catch {
      // toDataURL throws on a tainted canvas (a cross-origin video frame);
      // losing the image must never break the alert itself.
      return undefined;
    }
  }

  /** Capture native video pixels on click. The scoring canvas is limited to
   * 960px and the worker canvas may hold an older frame. A new capture canvas
   * also prevents a previous cross-origin source from tainting later exports. */
  function downloadReviewFrame() {
    setReviewDownload(null);
    const video = videoRef.current;
    const outcome = reviewFrameOutcome({
      running,
      video: video && {
        readyState: video.readyState,
        paused: video.paused,
        seeking: video.seeking,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
      },
      lastFrameAtMs: lastFrameAtRef.current,
      nowMs: Date.now(),
    });
    if (outcome !== 'ready' || !video) {
      setCaptureNotice(describeReviewFrameOutcome(outcome === 'ready' ? 'no-video' : outcome));
      return;
    }

    const capture = captureReviewFrame({
      source: video,
      createCanvas: () => document.createElement('canvas'),
      nowMs: () => Date.now(),
    });
    if (!capture.ok) {
      // no-context, draw-failed (a tainted canvas) or encode-failed: none of
      // these is actionable by the operator beyond trying again.
      setCaptureNotice('Không thể lưu ảnh gốc từ luồng camera này.');
      return;
    }
    setReviewDownload({
      url: capture.dataUrl,
      name: reviewFrameFileName(capture.capturedAtMs, capture.width, capture.height),
    });
    setCaptureNotice(
      `Ảnh gốc ${capture.width}x${capture.height} (t=${capture.mediaTimeSeconds.toFixed(2)}s) đã sẵn sàng. `
      + 'Tải về và gán nhãn trước khi huấn luyện.',
    );
  }

  function activeCameraIdentity() {
    return activeCameraRef.current ?? { cameraId: 'default', cameraName: 'Camera mặc định' };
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

  const startFaceRecognition = useCallback(() => {
    const client = faceClientRef.current ?? enrollClientRef.current
      ?? new FaceIdentityClient(() => runGenerationRef.current, monotonicNow);
    faceClientRef.current = client;
    enrollClientRef.current = null;
    client.setPeople(knownPeopleRef.current);
    client.start();
  }, []);

  /** Enrolled people from the server. Embeddings stay in memory in this tab only. */
  const refreshKnownPeople = useCallback(async (signal?: AbortSignal): Promise<string | null> => {
    try {
      const response = await fetch('/api/known-people', { cache: 'no-store', credentials: 'same-origin', signal });
      if (response.status === 401) return 'Phiên đăng nhập đã hết hạn.';
      const payload = await response.json().catch(() => null) as { people?: Array<{
        id: string; name: string; consentAt: string; embeddings: number[][];
        bodyEmbeddings?: Array<{ embedding: number[]; capturedAt: string }>;
        legacySamples?: number;
      }>; error?: string } | null;
      if (!response.ok || !payload?.people) return payload?.error ?? 'Không đọc được danh sách người quen.';
      if (signal?.aborted) return null;
      knownPeopleRef.current = payload.people.map((person) => ({
        id: person.id, name: person.name, embeddings: person.embeddings.map((e) => Float32Array.from(e)),
        bodyEmbeddings: (person.bodyEmbeddings ?? []).flatMap((body) => {
          const capturedAt = Date.parse(body.capturedAt);
          return Number.isFinite(capturedAt) ? [{ embedding: Float32Array.from(body.embedding), capturedAt }] : [];
        }),
      }));
      const bodyFreshMs = 12 * 60 * 60 * 1000;
      setKnownPeople(payload.people.map((person) => ({
        id: person.id, name: person.name, samples: person.embeddings.length, consentAt: person.consentAt,
        bodySamples: (person.bodyEmbeddings ?? []).filter((body) => Date.now() - Date.parse(body.capturedAt) <= bodyFreshMs).length,
        legacySamples: person.legacySamples ?? 0,
      })));
      faceClientRef.current?.setPeople(knownPeopleRef.current);
      // First enrolment while the camera runs: start recognising without a restart.
      if (!faceClientRef.current && knownPeopleRef.current.length && runningRef.current) startFaceRecognition();
      return null;
    } catch {
      return signal?.aborted ? null : 'Mất kết nối khi đọc danh sách người quen.';
    }
  }, [startFaceRecognition]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void refreshKnownPeople(controller.signal).then((error) => {
        if (error && !controller.signal.aborted) setFaceState(error);
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      enrollClientRef.current?.stop();
      enrollClientRef.current = null;
      faceClientRef.current?.stop();
      faceClientRef.current = null;
    };
  }, [refreshKnownPeople]);

  async function knownPeopleRequest(url: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<string | null> {
    try {
      const response = await fetch(url, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        return payload?.error ?? `Máy chủ trả về ${response.status}.`;
      }
      return await refreshKnownPeople();
    } catch {
      return 'Mất kết nối, chưa lưu được.';
    }
  }

  function enrollmentClient(): FaceIdentityClient {
    let client = faceClientRef.current ?? enrollClientRef.current;
    if (!client) {
      client = new FaceIdentityClient(() => runGenerationRef.current, monotonicNow);
      enrollClientRef.current = client;
    }
    return client;
  }

  async function captureFace(source: () => Promise<ImageBitmap>): Promise<{ embedding: number[] | null; reason: string | null }> {
    const client = enrollmentClient();
    let bitmap: ImageBitmap;
    try { bitmap = await source(); } catch { return { embedding: null, reason: 'Không đọc được ảnh.' }; }
    if (client !== faceClientRef.current && client !== enrollClientRef.current) {
      bitmap.close();
      return { embedding: null, reason: 'Đã dừng quét khuôn mặt. Hãy thử lại.' };
    }
    const result = await client.enroll(bitmap);
    return { embedding: result.embedding ? Array.from(result.embedding) : null, reason: result.reason };
  }

  /** Persist one confirmed behaviour event together with the frame that caused
   * it, and report whether it actually reached the server. */
  function deliverEvent(event: BehaviorEvent | FallAlert | (DeliverableEvent & { reminder: false }), result: FrameResult) {
    const eventDate = new Date();
    const occurredAt = eventDate.toISOString();
    const desktopLocal = process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1';
    const cameraPhotoTime = desktopLocal && isCameraPhotoAlert(event.behavior) ? formatAlertTime(eventDate) : undefined;
    // Who did it, as decided before this event (several face matches, or
    // clothing seen with a face earlier today). Stated with how it was decided.
    const person = event.trackId === null ? undefined : actionPersonName(event.trackId);
    const label = person ? `${event.label} — ${person}` : event.label;
    // Taken now, in the cycle that decided the event: the delivery below runs
    // later, when the frame canvas already holds another frame.
    const thumbnail = cameraPhotoTime ? result.datedThumbnail(cameraPhotoTime) : result.thumbnail();
    const fullFrame = result.fullFrame();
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
      label,
      level: event.level,
      image: thumbnail,
      occurredAt,
      cameraId,
      evidence,
      delivery: { synced: false, error: null },
      time: cameraPhotoTime ?? new Intl.DateTimeFormat('vi-VN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        day: '2-digit', month: '2-digit', year: 'numeric',
      }).format(eventDate),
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
    if (fullFrame) {
      const store = [{ id, dataUrl: fullFrame }, ...fullFrameStoreRef.current]
        .slice(0, EVIDENCE_FULL_FRAME_LIMIT);
      fullFrameStoreRef.current = store;
    }
    historyMutationRef.current += 1;
    setHistory((previous) => [item, ...previous].slice(0, 50));
    setDeliveryState((previous) => ({ ...previous, pending: previous.pending + 1 }));

    const deliveryEnvironment = browserDeliveryEnvironment();
    const notification = startAlertNotification(deliveryEnvironment, {
      id, label: event.label, level: event.level, time: item.time, image: thumbnail, person, camera: cameraName,
      behavior: event.behavior, reminder: event.reminder,
      desktopPhonePhoto: desktopLocal,
    });
    persistHistory(async () => {
      const report: AlertDeliveryReport = await deliverAlert(deliveryEnvironment, {
        id,
        label,
        person,
        level: event.level,
        time: item.time,
        occurredAt,
        cameraId,
        cameraName,
        image: thumbnail,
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
      }, notification);
      const failure = report.results.find((entry) => !entry.ok && entry.target !== 'notification');
      const sendResult = report.results.find((entry) => entry.target === 'notification');
      // A 401 means the session expired. The 60-second heartbeat would find it
      // eventually, and in the meantime every confirmed event would be lost with
      // only a line in the sync column to show it, so react to the first one.
      if (report.results.some((entry) => entry.status === 401)) {
        setError('Phiên đăng nhập đã hết hạn nên cảnh báo không được lưu. Đang đăng nhập lại.');
        window.location.replace('/login?expired=1');
      }
      historyMutationRef.current += 1;
      setHistory((previous) => previous.map((entry) => entry.id === id
        ? { ...entry, delivery: { synced: report.synced, error: failure?.error ?? null },
          notification: entry.notification?.sent ? entry.notification
            : sendResult ? { sent: sendResult.ok, error: sendResult.error, queued: sendResult.queued } : entry.notification }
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
      setZoneError(operatorMessage(reason, 'Không thể lưu vùng giám sát.'));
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
      setTotalModels(Object.values(registryRef.current.models).filter((model) => model.loadable).length);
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
    const assertLoadCurrent = () => {
      if (!isCurrent()) {
        throw new ModelLoadCancelledError(`Đã dừng camera trước khi ${label} tải xong.`);
      }
      if (key === 'phoneVerifier' && phoneVerifierLifecycleRef.current.isQuarantined()) {
        throw new ModelUnavailableError('Bộ kiểm tra điện thoại đã bị tắt trong phiên này (không phản hồi).');
      }
    };
    // Download/create may finish after stop or quarantine. Do not issue a new
    // create/probe on a verifier that has already been disabled.
    assertLoadCurrent();
    // The download above runs freely; entering the runtime waits its turn.
    const loaded = await ortLockRef.current.run(
      () => createModelSession(ort, spec, preferWebGpu, fetched?.bytes ?? spec.url),
    );

    // Probe, validate, then register — or release. A session that cannot prove it
    // runs must never reach sessionsRef: nothing frees it until the operator stops
    // the camera, and the detection loop would keep scoring frames through it.
    await commitProbedSession(label, {
      probe: () => {
        assertLoadCurrent();
        return ortLockRef.current.run(() => probeSessionShape(ort, loaded.session, spec.inputSize));
      },
      validate: (probe) => validateSessionContract(availability, loaded.session, probe),
      release: () => ortLockRef.current.run(() => releaseSessions([loaded.session])),
      register: () => {
        // Throwing here is the cancellation path: commitProbedSession() releases
        // the session because registration did not happen.
        if (!isCurrent()) {
          throw new ModelLoadCancelledError(`Đã dừng camera trước khi ${label} tải xong.`);
        }
        // Quarantine can begin while this load was downloading or probing.
        if (key === 'phoneVerifier' && !phoneVerifierLifecycleRef.current.adopt(loaded.session)) {
          throw new ModelUnavailableError('Bộ kiểm tra điện thoại đã bị tắt trong phiên này (không phản hồi).');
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
    // Knife is deliberately absent: it runs in its own WASM worker
    // (app/knife-worker.ts) and must never enter this runtime's session set.
    for (const [key, label] of [
      ['phoneFallback', 'model điện thoại cận cảnh'],
      // Optional by design: without it every COCO phone box passes unchanged,
      // which is exactly the behaviour before the verifier existed.
      ['phoneVerifier', 'bộ kiểm tra điện thoại'],
    ] as const) {
      if (!isCurrent()) return;
      if (key === 'phoneVerifier' && phoneVerifierLifecycleRef.current.isQuarantined()) {
        failed.push(`${label} (đã tắt vì không phản hồi; tải lại trang để bật lại)`);
        continue;
      }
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
    clearFaceLive();
    cycleRef.current = 0;
    frameErrorRef.current = null;
    setFeedStalled(false);
    // A fresh camera run has no temporal evidence and no resets yet. Leaving
    // these values from a previous run made a new Imou session appear to have
    // inherited its stalls, and could count a reset before any new evidence.
    trackersClearedRef.current = true;
    trackerResetsRef.current = { count: 0, byReason: {}, lastReason: null, lastAt: 0 };
    hlsStallBurstRef.current = createHlsStallBurstState(0);
    cachedPostureRef.current = [];
    fastDropRef.current.reset();
    setFastDropView(FAST_DROP_IDLE);
    postureStabilizerRef.current = createPostureStabilizerState();
    frameClockRef.current = createFrameClock();
    decisionRef.current = createDecisionState();
    frameCountersRef.current = { decoded: 0, scored: 0, repeated: 0, stale: 0, unusable: 0 };
    cachedFallbackRef.current = [];
    previousFallbackRef.current = [];
    fallbackScanAtRef.current = 0;
    knifeScanRef.current = createScanConfirmationState();
    knifeFunnelRef.current = createKnifeFunnel();
    qualityGrayRef.current = null;

    lastFrameStartedRef.current = 0;
    lastFrameAtRef.current = null;
    intrusionTrackerRef.current = createIntrusionTrackerState();
    setIntrusionState(zoneConfigRef.current.enabled ? 'Đang chờ người vào vùng' : 'Đã tắt');
    setFrameState('Chưa quét');
    // Every readout below describes the run being torn down or started, so none
    // of them may outlive it. Without this, stopping the camera left the last
    // measured FPS, the backend and the per-signal readings on screen, and a
    // failed start — which arrives here through stopCamera(false) — showed them
    // underneath "Không thể khởi động": a dashboard reporting a live system
    // next to the message saying it never came up.
    setBackend('Chưa khởi động');
    setFps(0);
    setPostureState('Chưa quét');
    setPhoneState('Chưa quét');
    // A stopped camera has not just failed to find a knife — it has not looked.
    // Every sibling readout clears to 'Chưa quét' for the same reason.
    setKnifeState('Chưa quét');
    setCameraQualityState('Chưa quét');
    // dangerState is deliberately left alone: it only ever holds
    // unavailableBehaviorSummary(), which states which behaviours have no valid
    // model. That is true whether or not a camera is running, and resetting it
    // to the idle 'An toàn' would claim safety from a system that is watching
    // nothing.
  }

  /** Everything time-based that a discontinuity in the video timeline
   * invalidates. The decision engine clears its own timers when it sees
   * `discontinuity`; these live outside it. */
  /** Why the temporal evidence was thrown away.
   *
   * Every reset restarts the posture vote from zero, so a reset that fires often
   * enough can hold "tư thế 0% nhất quán" forever on a model that is working
   * perfectly. Counting them, by reason, is what separates that from a genuinely
   * unstable model — and it is the difference between fixing the cause and
   * lowering the threshold until the number looks better. */
  function resetTemporalTrackers(reason: TrackerResetReason) {
    // Only a fresh frame contributes evidence, so once the trackers are empty
    // there is nothing left for a second reset to discard. Without this guard a
    // paused stream cleared them on every loop cycle — 541 times in 150 seconds
    // on production — which buried the one transition that mattered under noise
    // and rebuilt five tracker objects several times a second for nothing.
    if (trackersClearedRef.current) return false;
    trackersClearedRef.current = true;
    clearFaceBody();
    fastDropRef.current.reset();
    poseClientRef.current?.resetObservations();
    faceClientRef.current?.resetTracks();
    const resets = trackerResetsRef.current;
    resets.count += 1;
    resets.byReason[reason] = (resets.byReason[reason] ?? 0) + 1;
    resets.lastReason = reason;
    resets.lastAt = monotonicNow();
    postureStabilizerRef.current = createPostureStabilizerState();
    // Track ids restart at #1 with the stabilizer; incidents about the old ids must
    // not mute the next person's alert. Not every reason reaches evaluateFrame
    // (an inference failure does not), so it is done here as well.
    decisionRef.current = resetTemporal(decisionRef.current);
    intrusionTrackerRef.current = createIntrusionTrackerState();
    cachedPostureRef.current = [];
    cachedFallbackRef.current = [];
    previousFallbackRef.current = [];
    fallbackScanAtRef.current = 0;
    phoneTileRef.current = createPhoneTileState();
    // Keep the id of the scan already read, so that scan - which describes the
    // video before this reset - cannot become the first sighting of the next run.
    knifeScanRef.current = { ...createScanConfirmationState(), frameId: knifeScanRef.current.frameId };
    qualityGrayRef.current = null;
    return true;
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
    // Both listeners above are edges, and `play()` can reject — during a stream
    // rebuild the media is detached and the attempt is lost. By then the element
    // is already paused, so no second `pause` event will ever arrive and the two
    // edges have nothing left to fire on. Measured on production: the video sat
    // paused at readyState 4 on a visible, focused page for over a minute with
    // no play/pause event in sight, scoring no frames while the dashboard read
    // "ĐANG CHẠY" — and a single play() call then ran it for good.
    //
    // So the same throttled attempt also runs on a timer. This is a level check,
    // not a spin: resume() still returns immediately unless the video is paused
    // and the page visible, and its one-attempt-per-second throttle is the same
    // ceiling the edge path already had.
    const resumeTimer = window.setInterval(resume, RESUME_CHECK_MS);
    resumeCleanupRef.current = () => {
      window.clearInterval(resumeTimer);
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
    // No frame has been reported yet, so there is no counter to compare against.
    // Seeding a number here (it used to be `presentedFrames: 0`) invents a
    // reading the browser never gave: the frame clock then compares 0 to 0,
    // calls a running stream frozen, and the documented fall back to
    // `video.currentTime` never gets a chance to run.
    videoFrameCallbackRef.current = { handle, mediaTime: null, presentedFrames: null };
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
  function releaseStream(ownerGeneration = runGenerationRef.current) {
    releaseCameraRun(ownerGeneration, runGenerationRef.current,
      { hls: hlsRef, rtsp: rtspSessionRef, timer: liveEdgeTimerRef }, (timer) => window.clearInterval(timer));
  }

  /** Catch up a delayed HLS player to its own segment-aware sync position.
   * Buffered end minus two seconds can be ahead of that position and discard
   * the holdback needed for the next relay segment. RTSP retains its separate
   * buffered-edge policy below. */
  function startLiveEdgeWatchdog(video: HTMLVideoElement) {
    if (liveEdgeTimerRef.current !== null) window.clearInterval(liveEdgeTimerRef.current);
    liveEdgeTimerRef.current = window.setInterval(() => {
      if (video.seeking || video.readyState < 2 || video.paused) return;
      const buffered = video.buffered;
      if (!buffered.length) return;
      const player = hlsRef.current;
      if (player) {
        const ranges = Array.from({ length: buffered.length }, (_, index) =>
          [buffered.start(index), buffered.end(index)] as const);
        const target = hlsCatchUpPosition(video.currentTime, player.liveSyncPosition, ranges, LIVE_EDGE_MAX_DRIFT_S);
        if (target !== null) video.currentTime = target;
        return;
      }
      const edge = buffered.end(buffered.length - 1);
      if (edge - video.currentTime <= LIVE_EDGE_MAX_DRIFT_S) return;
      video.currentTime = Math.max(edge - LIVE_EDGE_TARGET_S, buffered.start(0));
    }, LIVE_EDGE_CHECK_MS);
  }

  // The loop redraws the overlay every cycle, so boxes are normally at most one
  // cycle old. That guarantee is only as good as the loop: a cycle that never
  // finishes leaves the last boxes painted over video that keeps moving, which
  // is how this was reported — "khung vẫn đứng yên". The loop cannot clean up
  // after itself when the loop is the thing that failed, so the check runs on
  // its own timer and does not care why: boxes older than their lifetime come
  // off, and the panel's own status text is left to say what is happening.
  useEffect(() => {
    if (!running) return undefined;
    const watchdog = window.setInterval(() => {
      if (!isOverlayStale(overlayDrawnAtRef.current, monotonicNow())) return;
      clearFaceBody();
      const canvas = canvasRef.current;
      const context = canvas && canvas.getContext('2d');
      if (!canvas || !context) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (zoneConfigRef.current.enabled) {
        drawIntrusionZone(context, zoneConfigRef.current.polygon, canvas.width, canvas.height, false);
      }
      overlayDrawnAtRef.current = 0;
    }, OVERLAY_WATCHDOG_INTERVAL_MS);
    return () => window.clearInterval(watchdog);
  }, [running, clearFaceBody]);

  /** An expired media ticket cannot be retried, only replaced: the ticket is
   * inside the URL, so a new one has to come from /api/imou/live. */
  async function reloadImouSource(player: HlsInstance, generation: number): Promise<boolean> {
    try {
      const response = await fetch(imouLiveEndpoint(imouForceSdRef.current), { cache: 'no-store', credentials: 'same-origin' });
      const answer = readImouLiveAnswer(response.status, await response.json().catch(() => null));
      if (generation !== runGenerationRef.current || hlsRef.current !== player) return false;
      imouCameraUnavailableRef.current = answer.kind === 'camera-unavailable';
      if (answer.kind === 'camera-unavailable') {
        // The operator's own action is the cure here, so they get the reason,
        // not "reconnecting".
        setError(answer.message);
        return false;
      }
      if (answer.kind !== 'ok') throw new Error(answer.message);
      imouQualityRef.current = answer.quality;
      player.loadSource(answer.hlsUrl);
      player.startLoad();
      return true;
    } catch (reason) {
      // Keep the vendor's wording in the console; the operator gets the
      // reconnection state from the banner the caller already set.
      console.error('Không lấy lại được URL luồng Imou.', reason);
      return false;
    }
  }

  function scheduleImouTicketRefresh(player: HlsInstance, generation: number, delay = IMOU_TICKET_REFRESH_MS) {
    if (generation !== runGenerationRef.current || hlsRef.current !== player) return;
    if (hlsTicketTimerRef.current !== null) window.clearTimeout(hlsTicketTimerRef.current);
    hlsTicketTimerRef.current = window.setTimeout(() => {
      hlsTicketTimerRef.current = null;
      if (generation !== runGenerationRef.current || !runningRef.current || hlsRef.current !== player) return;
      if (hlsRecoveryPendingRef.current || hlsRecoveryAttemptRef.current > 0) {
        scheduleImouTicketRefresh(player, generation, IMOU_SOURCE_RETRY_MS);
        return;
      }
      void reloadImouSource(player, generation).then((loaded) => {
        // MANIFEST_PARSED schedules the next normal refresh only after the new
        // playlist loads. If fetching its URL failed, retry before expiry.
        if (!loaded && generation === runGenerationRef.current && hlsRef.current === player) {
          scheduleImouTicketRefresh(player, generation, imouSourceRetryDelay(imouCameraUnavailableRef.current));
        }
      });
    }, delay);
  }

  /** HD could not be decoded in this browser (likely H.265): rebuild the
   * player's media buffers and load the SD stream in place, and keep asking for
   * SD from here on. MANIFEST_PARSED on the new source schedules its refresh.
   * Resolves false if no SD source could be loaded. */
  function fallBackToSd(player: HlsInstance, generation: number): Promise<boolean> {
    imouForceSdRef.current = true;
    imouQualityRef.current = 'sd';
    console.warn('Trình duyệt không giải mã được luồng Imou HD; chuyển sang SD.');
    setDetail('Luồng HD không phát được trên trình duyệt này, đã chuyển về SD.');
    try {
      player.recoverMediaError();
    } catch (reason) {
      console.error('Không dựng lại được bộ đệm video.', reason);
    }
    return reloadImouSource(player, generation);
  }

  /** Both ways an Imou stream dies end up here: a fatal player error, and a
   * stall the player never reports. One recovery may be in flight at a time,
   * and it is dropped if the operator has since stopped the run. */
  function requestImouRecovery(kind: HlsFatalKind, generation: number) {
    const player = hlsRef.current;
    if (!player || hlsRecoveryPendingRef.current) return;
    if (generation !== runGenerationRef.current || !runningRef.current) return;
    hlsRecoveryAttemptRef.current += 1;
    scheduleImouRecovery(player, generation, kind, hlsRecoveryAttemptRef.current);
  }

  /** Fatal player errors after startup used to reach a promise that had already
   * settled, which meant the stream stopped and nothing tried to bring it back.
   * This is that missing half. */
  function scheduleImouRecovery(player: HlsInstance, generation: number, kind: HlsFatalKind, attempt: number) {
    if (generation !== runGenerationRef.current || !runningRef.current) return;
    const plan = planHlsRecovery(kind, attempt);
    if (plan.action === 'give-up') {
      hlsRecoveryPendingRef.current = false;
      stopCamera(false);
      setRunning(false);
      setHeadline('Mất luồng Imou Cloud');
      setDetail('Đã thử kết nối lại nhiều lần nhưng không nhận được video. Giám sát đã dừng.');
      setLevel('warning');
      setError('Mất kết nối luồng Imou Cloud. Hệ thống dừng giám sát thay vì để màn hình trông như đang theo dõi.');
      return;
    }
    setError(`Mất luồng Imou Cloud, đang kết nối lại (lần ${attempt}/${MAX_HLS_RECOVERY_ATTEMPTS})…`);
    if (hlsRecoveryTimerRef.current !== null) window.clearTimeout(hlsRecoveryTimerRef.current);
    hlsRecoveryPendingRef.current = true;
    hlsRecoveryTimerRef.current = window.setTimeout(() => {
      hlsRecoveryTimerRef.current = null;
      hlsRecoveryPendingRef.current = false;
      if (generation !== runGenerationRef.current || !runningRef.current || hlsRef.current !== player) return;
      try {
        if (plan.action === 'recover-media') player.recoverMediaError();
        else if (plan.action === 'restart-load') player.startLoad();
        else void reloadImouSource(player, generation).then((loaded) => {
          if (loaded && generation === runGenerationRef.current && hlsRef.current === player) {
            scheduleImouTicketRefresh(player, generation);
          }
        });
      } catch (reason) {
        console.error('Không phục hồi được luồng Imou.', reason);
      }
    }, plan.delayMs);
  }

  /** A WebAssembly heap that has faulted stays faulted, so the cure is a new
   * session rather than another attempt on the broken one. Restarting the run
   * is deliberate reuse of the path that is known to build a working engine;
   * inventing a partial reload here would be a second, untested way to do the
   * same thing. */
  async function recoverInferenceEngine(recovery: 'rebuild-without-webgpu' | 'give-up') {
    if (recovery === 'give-up') {
      stopCamera(false);
      setRunning(false);
      setHeadline('Bộ suy luận không hoạt động');
      setDetail('Đã tải lại model nhưng vẫn lỗi. Giám sát đã dừng thay vì chạy mà không nhận diện được gì.');
      setLevel('warning');
      setError('Bộ suy luận lỗi liên tục kể cả sau khi tải lại. Hãy tải lại trang; nếu vẫn lỗi, máy này chưa chạy được model.');
      return;
    }
    inferenceRebuiltRef.current = true;
    webGpuDisabledRef.current = true;
    inferenceFailuresRef.current = 0;
    setError('Bộ suy luận lỗi liên tục, đang tải lại model và chuyển sang xử lý bằng CPU…');
    stopCamera(false);
    await startCamera();
  }

  function stopCamera(updateUi = true, releaseInference = true) {
    runningRef.current = false;
    startingRef.current = false;
    runGenerationRef.current += 1;
    activeCameraRef.current = null;
    latestFpsRef.current = 0;
    if (loopTimerRef.current !== null) window.clearTimeout(loopTimerRef.current);
    loopTimerRef.current = null;
    // A reconnection scheduled for a run the operator has ended would restart
    // a stream nobody asked to watch.
    if (hlsRecoveryTimerRef.current !== null) window.clearTimeout(hlsRecoveryTimerRef.current);
    hlsRecoveryTimerRef.current = null;
    if (hlsTicketTimerRef.current !== null) window.clearTimeout(hlsTicketTimerRef.current);
    hlsTicketTimerRef.current = null;
    hlsRecoveryPendingRef.current = false;
    hlsRecoveryAttemptRef.current = 0;
    hlsStallBurstRef.current = createHlsStallBurstState(0);
    // webGpuDisabledRef and inferenceRebuiltRef deliberately survive: they are
    // what stops a rebuild handing the same backend back to the same fault.
    inferenceFailuresRef.current = 0;
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    resumeCleanupRef.current?.();
    stopTrackingPresentedFrames(videoRef.current);
    // Terminated, and its last result dropped with it: a restarted camera must
    // never be handed a knife box belonging to the run that just ended.
    knifeClientRef.current?.stop();
    knifeClientRef.current = null;
    knifeAssessedRef.current = false;
    poseClientRef.current?.stop();
    poseClientRef.current = null;
    setPoseShadowState('Không chạy');
    faceClientRef.current?.stop();
    faceClientRef.current = null;
    // The tally is the measurement, so the last one stays readable after Stop.
    if (actionShadowRef.current) {
      setActionShadowState(`Đã dừng · ${actionShadowRef.current.describe()}`);
      setActionTrialSnapshot({ ...actionShadowRef.current.snapshot(monotonicNow()), status: 'stopped', scores: [] });
    }
    actionShadowRef.current?.stop();
    actionShadowRef.current = null;
    releaseStream();
    rtspReconnectingRef.current = false;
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
    // The verifier's teardown belongs to its lifecycle, which waits for a run
    // still executing on it instead of releasing the session underneath.
    const verifierSession = sessionsRef.current.phoneVerifier;
    const sessions = Object.values(sessionsRef.current).filter((session) => session !== verifierSession);
    sessionsRef.current = {};
    modelHashRef.current = {};
    setLoadedModels(0);
    if (releaseInference) {
      void ortLockRef.current.run(() => releaseSessions(sessions));
      if (verifierSession) phoneVerifierLifecycleRef.current.retire(verifierSession);
    }
    resetDetectionState();
    setLoading(false);
    if (updateUi) {
      setRunning(false);
      setError('');
      setHeadline('Đã dừng camera');
      setDetail('Nhấn Bật camera khi bạn muốn tiếp tục giám sát.');
      setLevel('idle');
    }
  }

  function actionPersonName(trackId: number) {
    return describeIdentity(faceClientRef.current?.identity.identityOf(trackId) ?? null) ?? undefined;
  }

  function changeFallNotifications(enabled: boolean) {
    fallNotificationRef.current = enabled;
    setFallNotifications(enabled);
    try { window.localStorage.setItem(FALL_ALERT_STORAGE_KEY, enabled ? 'on' : 'off'); } catch { /* session only */ }
  }

  function startFaceScan() {
    const panel = knownPeoplePanelRef.current;
    panel?.scrollIntoView({ block: 'nearest' });
    panel?.querySelector<HTMLInputElement>('input:not([type=checkbox])')?.focus({ preventScroll: true });
    if (!runningRef.current && !startingRef.current) void startCamera();
  }

  async function startCamera() {
    if (runningRef.current || startingRef.current) return;
    if (inferenceQuarantinedRef.current) {
      setRunning(false);
      setHeadline('Bộ suy luận không phản hồi');
      setDetail('Phiên suy luận cũ vẫn có thể đang chạy. Hãy tải lại trang trước khi bật camera lại.');
      setLevel('danger');
      setError('Đã dừng an toàn để tránh chạy chồng nhiều lượt suy luận trên cùng vùng nhớ WebAssembly.');
      setLoadingText('Cần tải lại trang để cấp mới bộ nhớ cho model');
      return;
    }
    const generation = ++runGenerationRef.current;
    startingRef.current = true;
    rtspReconnectingRef.current = false;
    reconnectCountRef.current = 0;
    rtspFailuresRef.current = 0;
    ffmpegFailuresRef.current = 0;
    modelLoadStartedAtRef.current = Date.now();
    modelLoadDurationMsRef.current = null;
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
        let cameraId = selectedCameraId;
        if (!cameraId) {
          // Before camera permission the browser lists one nameless "Camera 1",
          // so nothing can be chosen and the default (usually the laptop's own
          // camera) would open and be remembered. Ask for permission first, read
          // the real list, pick (remembered, else an external USB camera), then
          // open that one.
          const permission = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          permission.getTracks().forEach((track) => track.stop());
          if (generation !== runGenerationRef.current) return;
          const devices = (await navigator.mediaDevices.enumerateDevices()).filter((item) => item.kind === 'videoinput');
          if (generation !== runGenerationRef.current) return;
          let remembered: ReturnType<typeof parseWebcamChoice> = null;
          try {
            remembered = parseWebcamChoice(localStorage.getItem(WEBCAM_CHOICE_KEY));
          } catch {
            // Storage unavailable: choose from the device list alone.
          }
          const choice = pickWebcamChoice(devices, '', remembered);
          cameraId = choice.deviceId;
          webcamChoiceReasonRef.current = choice.reason;
          setCameras(devices);
          setSelectedCameraId(cameraId);
        }
        let openedChosenCamera = true;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 1280 }, height: { ideal: 720 },
              ...(cameraId ? { deviceId: { exact: cameraId } } : { facingMode: 'user' }),
            },
            audio: false,
          });
        } catch (reason) {
          if (generation !== runGenerationRef.current) return;
          const retryDefault = cameraId && reason instanceof DOMException
            && ['NotFoundError', 'OverconstrainedError'].includes(reason.name);
          if (!retryDefault) throw reason;
          stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
          });
          // The chosen camera is missing (unplugged); the default stands in for
          // this session only and must not overwrite the remembered choice.
          openedChosenCamera = false;
        }
        const openedTrack = stream.getVideoTracks()[0];
        if (generation !== runGenerationRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        activeCameraRef.current = openedWebcamIdentity(openedTrack);
        const openedId = openedTrack?.getSettings().deviceId;
        // A stand-in for a remembered camera that is missing must not replace it;
        // an explicit pick or a real preference may be remembered.
        if (openedChosenCamera && openedId && mayRememberWebcam(webcamChoiceReasonRef.current)) {
          try {
            localStorage.setItem(WEBCAM_CHOICE_KEY, serializeWebcamChoice({ deviceId: openedId, label: openedTrack.label }));
          } catch {
            // Remembering the camera is a convenience; monitoring continues without it.
          }
        }
      } else if (videoSource === 'rtsp') {
        if (!selectedRtspId) throw new Error('Chưa chọn camera RTSP. Hãy thêm một camera trước.');
        video.muted = true;
        // No proxy, no segments, no playlist: FFmpeg in the main process reads
        // the camera and the fragments land straight in the media buffer.
        const selected = rtspCameras.find((camera) => camera.id === selectedRtspId);
        activeCameraRef.current = { cameraId: selectedRtspId, cameraName: selected?.name || 'Camera RTSP' };
        await playRtspCamera(video, selectedRtspId, {
          onSession: (session) => { rtspSessionRef.current = session; },
          // Only this source produces fragments; a webcam gives frames the
          // browser already owns and there is nothing to record.
          clipRecorder: clipBufferRef.current,
          // Failures after playback started used to be discarded entirely: the
          // promise had resolved, and the same `settled` flag gated the error
          // path. The operator watched a frozen frame behind a green badge.
          onRuntimeError: (failure) => {
            if (generation !== runGenerationRef.current) return;
            rtspFailuresRef.current += 1;
            ffmpegFailuresRef.current += 1;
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
              rtspReconnectingRef.current = true;
              reconnectCountRef.current += 1;
              setHeadline('Đang kết nối lại camera RTSP');
              setLevel('warning');
            }
            if (state === 'playing') {
              rtspReconnectingRef.current = false;
              setError('');
            }
          },
        });
      } else {
        const response = await fetch(imouLiveEndpoint(imouForceSdRef.current), { cache: 'no-store', credentials: 'same-origin' });
        const answer = readImouLiveAnswer(response.status, await response.json().catch(() => null));
        if (generation !== runGenerationRef.current) return;
        if (answer.kind !== 'ok') throw new Error(answer.message);
        activeCameraRef.current = { cameraId: 'imou', cameraName: 'Imou Cloud' };
        imouCameraUnavailableRef.current = false;
        imouQualityRef.current = answer.quality;
        video.crossOrigin = 'anonymous';
        video.muted = true;
        const Hls = await loadHls();
        if (generation !== runGenerationRef.current) return;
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
            // This cap only applies if lowLatencyMode is enabled. In plain
            // HLS, the watchdog above uses the player's liveSyncPosition.
            maxLiveSyncPlaybackRate: 1.5,
            maxBufferLength: 8,
            backBufferLength: 10,
          });
          hlsRef.current = player;
          hlsDiagnosticsRef.current = createHlsDiagnostics();
          // Startup failures reject the promise below; failures after it has
          // settled are the ones that used to vanish, so they go to the
          // reconnection path instead.
          let manifestSettled = false;
          hlsRecoveryAttemptRef.current = 0;
          hlsRecoveryPendingRef.current = false;
          player.on(Hls.Events.FRAG_BUFFERED, () => {
            if (generation !== runGenerationRef.current) return;
            hlsDiagnosticsRef.current.fragments += 1;
            hlsDiagnosticsRef.current.lastFragmentAt = monotonicNow();
            if (hlsRecoveryAttemptRef.current === 0 || generation !== runGenerationRef.current) return;
            // Video is flowing again: the next outage starts its own budget and
            // the operator stops reading an error that no longer applies.
            hlsRecoveryAttemptRef.current = 0;
            setError('');
          });
          player.loadSource(answer.hlsUrl);
          player.attachMedia(video);
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error('Imou Cloud mất quá lâu để trả video.')), 20_000);
            player.on(Hls.Events.MANIFEST_PARSED, () => {
              if (generation !== runGenerationRef.current || hlsRef.current !== player) return;
              window.clearTimeout(timeout);
              manifestSettled = true;
              hlsStallBurstRef.current = createHlsStallBurstState(monotonicNow());
              scheduleImouTicketRefresh(player, generation);
              resolve();
            });
            player.on(Hls.Events.ERROR, (_event, data) => {
              const issue = data as { fatal?: boolean; details?: string; type?: string; response?: { code?: number } };
              if (generation !== runGenerationRef.current) return;
              recordHlsIssue(hlsDiagnosticsRef.current, issue);
              if (!issue.fatal) return;
              const kind = hlsFatalKind(issue.type);
              if (shouldFallBackToSd(imouQualityRef.current, kind, issue.details)) {
                // Before the manifest settles, the startup promise stays
                // pending: the SD source's MANIFEST_PARSED resolves it, and
                // the 20 s startup timeout still applies.
                void fallBackToSd(player, generation).then((loaded) => {
                  if (loaded || generation !== runGenerationRef.current) return;
                  if (manifestSettled) requestImouRecovery('network', generation);
                  else {
                    window.clearTimeout(timeout);
                    reject(new Error('Không phát được luồng Imou HD và không lấy được luồng SD.'));
                  }
                });
                return;
              }
              if (manifestSettled) {
                requestImouRecovery(kind, generation);
                return;
              }
              window.clearTimeout(timeout);
              const suffix = [issue.details, issue.response?.code].filter(Boolean).join(' / ');
              const fallback = `Không phát được luồng Imou Cloud${suffix ? ` (${suffix})` : ''}.`;
              void proxyFailureReason(answer.hlsUrl)
                .then((reason) => reject(new Error(reason || fallback)));
            });
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          const player: HlsInstance = createNativeHlsPlayer(video,
            () => generation === runGenerationRef.current && hlsRef.current === player,
            () => {
              scheduleImouTicketRefresh(player, generation);
            },
            () => requestImouRecovery('network', generation),
            () => { hlsRecoveryAttemptRef.current = 0; });
          hlsRef.current = player;
          player.loadSource(answer.hlsUrl);
          scheduleImouTicketRefresh(player, generation);
        } else {
          throw new Error('Trình duyệt không hỗ trợ phát luồng Imou.');
        }
        if (generation !== runGenerationRef.current) return;
        startLiveEdgeWatchdog(video);
      }
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream(generation);
        return;
      }
      if (stream) {
        streamRef.current = stream;
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (streamRef.current !== stream) return;
          stopCamera(false);
          setRunning(false);
          setHeadline('Camera đã bị ngắt kết nối');
          // iOS ends the camera when Safari is left or the phone locks; there is nothing to plug in.
          setDetail(isAppleMobileWebKit(navigator)
            ? 'iPhone/iPad đã tắt camera khi rời trình duyệt hoặc khoá màn hình. Hãy bật lại camera.'
            : 'Hãy cắm lại camera, chọn đúng nguồn rồi bật lại.');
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
        releaseStream(generation);
        return;
      }

      // An adapter, not just the object: see webGpuAdapterAvailable(). A run
      // that has already faulted on WebGPU does not ask again.
      let preferWebGpu = !webGpuDisabledRef.current && await webGpuAdapterAvailable();
      if (generation !== runGenerationRef.current) return;
      preferWebGpuRef.current = preferWebGpu;
      // Guarded like the optional loads: without it a camera stopped mid-download
      // still registered the session after stopCamera() emptied the refs, and
      // nothing ever released it.
      const startIsCurrent = () => generation === runGenerationRef.current;
      const loadRequiredModels = async () => {
        await ensureModel('phone', 'model nhận diện người và điện thoại', preferWebGpu, startIsCurrent);
        await ensureModel('posture', 'bộ phân loại tư thế', preferWebGpu, startIsCurrent);
      };
      try {
        await loadRequiredModels();
      } catch (reason) {
        // A WebGPU session can be created and then fail its first run (Safari's
        // WebGPU is one place). recoverInferenceEngine() only covers faults after
        // start, so without this every later start offered the same GPU again.
        // ORT already runs on this thread, so the CPU path needs no new runtime.
        if (!preferWebGpu || !startIsCurrent() || reason instanceof ModelLoadCancelledError
          || reason instanceof ModelUnavailableError || isWasmMemoryRefusal(reason)) throw reason;
        console.warn('Model không chạy được trên WebGPU, thử lại bằng CPU.', reason);
        webGpuDisabledRef.current = true;
        preferWebGpu = false;
        preferWebGpuRef.current = false;
        await loadRequiredModels();
      }
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream(generation);
        return;
      }

      runningRef.current = true;
      startingRef.current = false;
      if (hlsRef.current) scheduleImouTicketRefresh(hlsRef.current, generation,
        Math.max(0, IMOU_TICKET_REFRESH_MS - (Date.now() - (modelLoadStartedAtRef.current ?? Date.now()))));
      modelLoadDurationMsRef.current = modelLoadStartedAtRef.current === null
        ? null
        : Date.now() - modelLoadStartedAtRef.current;
      setRunning(true);
      setLoading(false);
      setHeadline('Đang giám sát trực tiếp');
      setDetail(videoSource === 'imou'
        ? 'Luồng đi qua Imou Cloud; AI nhận diện chạy trên thiết bị này.'
        : 'Luồng camera và AI nhận diện đều chạy cục bộ trên thiết bị này.');
      setLevel('safe');
      // Its own realm, its own WebAssembly memory, WASM provider only. A fault
      // in the knife detector cannot reach the runtime scoring person, phone
      // and posture, which is the entire reason it is out here.
      knifeClientRef.current?.stop();
      const knifeSpec = manifestRef.current?.knife;
      // A second ONNX Runtime with its own 4 GB shared memory is what iOS WebKit
      // refuses (apple-mobile.ts), so on iPhone/iPad the model joins the page's
      // runtime instead, on the CPU and under the same lock (knife-inpage.ts).
      const pageOrt = ortRef.current;
      const knifeInPage = isAppleMobileWebKit(navigator);
      if (knifeSpec?.published && (!knifeInPage || pageOrt)) {
        knifeClientRef.current = new KnifeWorkerClient(
          knifeSpec,
          () => runGenerationRef.current,
          monotonicNow,
          undefined,
          knifeInPage && pageOrt ? {
            transport: () => new InPageKnifeTransport(pageOrt, ortLockRef.current),
            minIntervalMs: IN_PAGE_KNIFE_INTERVAL_MS,
            maxRegions: IN_PAGE_KNIFE_MAX_REGIONS,
          } : undefined,
        );
        knifeClientRef.current.start();
      }
      poseClientRef.current?.stop();
      actionShadowRef.current?.stop();
      actionShadowRef.current = null;
      fallAlertEpisodeRef.current = 0;
      webFallCursorRef.current = { count: 0 };
      setActionTrialSnapshot(null);
      setActionShadowState(null);
      if (RUNTIME_FEATURES.actionShadow && actionTrialEnabled) {
        actionShadowRef.current = new ActionShadowClient(fallPreview, fallModelV2 ? 'v2' : 'v1');
        actionShadowRef.current.start();
      }
      if (RUNTIME_FEATURES.posePosture) {
        poseClientRef.current = new PoseClient(() => runGenerationRef.current, monotonicNow,
          actionShadowRef.current
            ? { minIntervalMs: ACTION_SHADOW_POSE_INTERVAL_MS, actionShadow: actionShadowRef.current }
            : {});
        poseClientRef.current.start();
      }
      if (knownPeopleRef.current.length) startFaceRecognition();
      void loadOptionalModels(preferWebGpu, generation);
      void inferenceLoop(video, generation);
    } catch (reason) {
      if (generation !== runGenerationRef.current) {
        stream?.getTracks().forEach((track) => track.stop());
        releaseStream(generation);
        return;
      }
      stopCamera(false);
      // A start that failed is not running. `stopCamera(false)` leaves the idle
      // messaging alone so this block can write its own, but the run *state* is
      // not messaging, and leaving it set is how the dashboard ended up showing
      // "ĐANG CHẠY" and a "Dừng camera" button over zero loaded models, no video
      // and no inference — measured on production, and the one state a system
      // meant to watch a shift must never be in. Harmless until the engine
      // rebuild began calling startCamera() while `running` was already true.
      setRunning(false);
      // Classify on the raw message and display the filtered one. Reading the
      // filtered message here would break the permission case: 'NotAllowedError'
      // is exactly the kind of foreign text the filter replaces, so the check
      // would never match again and a denied camera would report a generic
      // failure instead of telling the operator to grant the permission.
      const raw = reason instanceof Error ? reason.message : '';
      const failure = describeCameraStartFailure(reason, videoSource);
      setError(raw.includes('Permission') || raw.includes('NotAllowed')
        ? 'Bạn chưa cho phép sử dụng camera. Hãy mở quyền camera trên thanh địa chỉ rồi thử lại.'
        : isWasmMemoryRefusal(reason) ? failure.error : operatorMessage(reason, 'Không thể mở camera hoặc tải model.'));
      const recoveryFailure = describeStartFailure(inferenceRebuiltRef.current);
      setHeadline(inferenceRebuiltRef.current ? recoveryFailure.headline : failure.headline);
      setDetail(inferenceRebuiltRef.current ? recoveryFailure.detail : failure.detail);
      setLoadingText(failure.loadingText);
      setLevel('danger');
      setLoading(false);
    }
  }

  /** Report what the decision engine concluded. Display only: every behaviour was
   * already evaluated and every event already emitted before this runs. */
  function applyDecision(decision: ReturnType<typeof evaluateFrame>['decision'], sample: FrameSample) {
    setFrameState(frameStatusMessage(sample));
    setFeedStalled(sample.status === 'stale' || sample.status === 'unusable');
    setCameraQualityState(decision.behaviors.camera_quality.detail);
    // "Không phát hiện" is a finding, and a detector that never ran has not made
    // one. Any run without a knife session — the load failed, or the model was
    // skipped because this runtime cannot run it — has to read as "not assessed",
    // never as an all-clear the operator might act on.
    setKnifeState(describeKnifeState({
      status: knifeClientRef.current?.statusNow() ?? 'unavailable',
      hasFreshResult: knifeAssessedRef.current,
      detectionDetail: [
        decision.behaviors.knife_holder.detail,
        describeLastKnifeScan(knifeFunnelRef.current),
      ].filter(Boolean).join(' · '),
    }));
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
      sitting_phone: [...sittingPhoneBanner(decision.behaviors.sitting_phone)],
      crowd: [
        `Cảnh báo: ${decision.behaviors.crowd.detail}`,
        `Mật độ người vượt ngưỡng ${DEFAULT_DECISION_OPTIONS.crowdPersonThreshold} và đã duy trì đủ thời gian xác nhận.`,
      ],
      safe: ['Đang giám sát · chưa có cảnh báo', 'Theo dõi tư thế, điện thoại, dao và vùng giám sát.'],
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
    setFps(latestFpsRef.current);
    const counters = frameCountersRef.current;
    // The verdict leads, because it is the part that needs acting on; the frame
    // accounting follows, because it is the part that explains it.
    setPerfState(
      `${describeBudget(perfWindowRef.current.evaluate())}`
      + ` · khung mới ${counters.decoded}/chấm ${counters.scored}`
      + ` · lặp ${counters.repeated} · đứng hình ${counters.stale} · không dùng được ${counters.unusable}`
      // Posture votes and the resets that wipe them, side by side: "0% nhất quán"
      // means something different when the vote is young than when it is being
      // restarted every second, and only these two numbers together say which.
      + ` · tư thế ${describePostureTracks(postureStabilizerRef.current)}`
      + ` · reset ${describeTrackerResets(trackerResetsRef.current)}`
      // The knife detector runs in another realm, so its health is invisible
      // from everything above. Without these numbers "no knife alert" cannot be
      // told apart from "the detector never ran".
      + ` · dao ${describeKnifeDiagnostics(knifeClientRef.current?.diagnostics() ?? null)}`
      + ` · ${describeKnifeFunnel(knifeFunnelRef.current)}`
      + (hlsRef.current ? ` · ${describeHlsDiagnostics(hlsDiagnosticsRef.current, now)}` : ''),
    );
    setPoseShadowState(poseClientRef.current?.describe() ?? 'Không chạy');
    setFaceState(faceClientRef.current?.describe()
      ?? (knownPeopleRef.current.length ? 'Bật camera để nhận diện người quen' : 'Chưa đăng ký ai'));
    if (actionShadowRef.current) {
      setActionShadowState(actionShadowRef.current.describe());
      setActionTrialSnapshot(actionShadowRef.current.snapshot(now));
    }
  }

  async function inferenceLoop(video: HTMLVideoElement, generation: number) {
    if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
    const started = monotonicNow();
    if (lastFrameStartedRef.current) {
      latestFpsRef.current = Number((1000 / Math.max(started - lastFrameStartedRef.current, 1)).toFixed(1));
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
        // `video.currentTime` is the element's own media clock and is always
        // current. rVFC's `mediaTime` belongs to the last *painted* frame, so it
        // freezes whenever the compositor stops painting — reading media
        // progress from it made an advancing stream look stuck.
        mediaTime: video.currentTime,
        now: monotonicNow(),
        seeking: video.seeking,
        presentedFrames: presented?.presentedFrames ?? undefined,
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
        const playbackSuspended = video.paused || document.visibilityState !== 'visible';
        if (sample.status === 'stale' || sample.status === 'unusable') {
          const reset = resetTemporalTrackers(playbackSuspended ? 'PLAYBACK_SUSPENDED' : 'STREAM_STALLED');
          if (reset && sample.status === 'stale' && !playbackSuspended
              && sample.frozenForMs < STREAM_STALL_RECOVERY_MS && hlsRef.current) {
            const burst = recordHlsShortStall(hlsStallBurstRef.current, sample.captureTime);
            hlsStallBurstRef.current = burst.state;
            if (burst.refreshSource) {
              // Repeated short gaps never reach the continuous 12s guard. A
              // single bounded URL refresh can end the bad relay stretch.
              scheduleImouTicketRefresh(hlsRef.current, generation, 0);
            }
          }
        }
        // A stall the player never called an error is still an outage. Only the
        // frame clock can see it, so this is where the Imou stream asks to be
        // rebuilt; hlsRef is set for that source alone, and a dead webcam is not
        // something a new stream URL would fix.
        if (hlsRef.current && isStreamStalled(sample.frozenForMs, video.paused, !document.hidden)) {
          requestImouRecovery('network', generation);
        }
        applyDecision(paused.decision, sample);
        context2dOf(canvas)?.clearRect(0, 0, canvas.width, canvas.height);
        overlayDrawnAtRef.current = 0;
        reschedule(sample.status === 'unusable' ? 250 : 80);
        return;
      }
      lastFrameAtRef.current = Date.now();
      if (sample.discontinuity) resetTemporalTrackers('FRAME_DISCONTINUITY');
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
      frameCanvasDrawRef.current = {};
      // Same instant, full resolution, and only when the knife worker will take
      // this frame: its person crops then get the stream's real pixels instead
      // of the 960 px copy. At or below 960 px the scored frame already is that.
      let knifeSource: HTMLCanvasElement = frameCanvas;
      const nativeWidth = Math.min(1920, video.videoWidth || frameWidth);
      if (nativeWidth > frameWidth && knifeClientRef.current?.readyForFrame()) {
        const nativeHeight = Math.round(nativeWidth * frameHeight / frameWidth);
        const nativeCanvas = knifeSourceCanvasRef.current || document.createElement('canvas');
        knifeSourceCanvasRef.current = nativeCanvas;
        if (nativeCanvas.width !== nativeWidth || nativeCanvas.height !== nativeHeight) {
          nativeCanvas.width = nativeWidth;
          nativeCanvas.height = nativeHeight;
        }
        nativeCanvas.getContext('2d')?.drawImage(video, 0, 0, nativeWidth, nativeHeight);
        knifeSource = nativeCanvas;
      }
      cycleRef.current += 1;
      stageTimingRef.current.capture = monotonicNow() - captureStarted;

      // --- Frame quality ----------------------------------------------------
      const qualityStarted = monotonicNow();
      const qualityCanvas = qualityCanvasRef.current || document.createElement('canvas');
      qualityCanvasRef.current = qualityCanvas;
      // Assigning a canvas dimension reallocates its bitmap even when the value
      // is unchanged, so only a new canvas is sized.
      if (qualityCanvas.width !== 64 || qualityCanvas.height !== 36) {
        qualityCanvas.width = 64;
        qualityCanvas.height = 36;
      }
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
        resetTemporalTrackers('QUALITY_DEGRADED');
        const evidence = buildFrameResult(sample, frameCanvas, frameWidth, frameHeight, []);
        for (const event of degraded.decision.events) deliverEvent(event, evidence);
        applyDecision(degraded.decision, sample);
        setCameraQualityState(`${degraded.decision.behaviors.camera_quality.confirmed ? 'Không đạt' : 'Đang kiểm tra'} · ${cameraQualityMessage(frameAnalysis.reason)}`);
        setDetail(cameraQualityMessage(frameAnalysis.reason));
        clearOverlay(context, frameWidth, frameHeight);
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
      // The timeout answers this loop on time; the lock stays held until the run
      // itself settles, so a background model load never enters mid-run.
      let cocoRun: Promise<unknown> = Promise.resolve();
      const raw = await lockedRun(ortLockRef.current, () => {
        const work = runSession(ort, cocoSession, manifest.phone, frameCanvas, frameWidth, frameHeight);
        cocoRun = work;
        return withInferenceTimeout(work);
      }, () => cocoRun, {
        // A run that never settles (a wedged verifier run, a hung optional
        // create/probe) would otherwise keep this loop waiting forever while the
        // dashboard still said it was watching. Same outcome as a timed-out run:
        // quarantine the runtime and ask for a reload (see the catch below).
        withinMs: RUNTIME_LOCK_WAIT_MS,
        onTimeout: () => new InferenceTimeoutError(),
      });
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
      stageTimingRef.current.inference = monotonicNow() - inferenceStarted;
      if (!raw) {
        clearOverlay(context, frameWidth, frameHeight);
        reschedule(250);
        return;
      }
      const decodeStarted = monotonicNow();
      let phoneDetections = decodeDetections(raw, manifest.phone, 'phone', new Set([67]));
      const decodedPeople = decodeDetections(raw, manifest.posture, 'posture', new Set([0]));
      const deskMode = videoSource === 'webcam' && deskCameraRef.current;
      const postureRaw = deskMode
        ? filterDeskPeople(decodedPeople, { width: frameWidth, height: frameHeight })
        : decodedPeople;
      stageTimingRef.current.decode = monotonicNow() - decodeStarted;

      // Phones and tablets only: their upright frame reaches the model at half
      // size, so a cycle that found no phone also looks at one full-width square
      // (app/phone-tiles.ts). A PC never tiles and this block changes nothing there.
      const tiling = isPhoneOrTablet(navigator);
      const phoneTile: PhoneTile | null = tiling && !phoneDetections.length
        ? phoneTileToScan(phoneTileRef.current, frameWidth, frameHeight, cycleRef.current)
        : null;
      if (phoneTile) {
        const tileStarted = monotonicNow();
        const tileCanvas = phoneTileCanvasRef.current || document.createElement('canvas');
        phoneTileCanvasRef.current = tileCanvas;
        if (tileCanvas.width !== phoneTile.size || tileCanvas.height !== phoneTile.size) {
          tileCanvas.width = phoneTile.size;
          tileCanvas.height = phoneTile.size;
        }
        tileCanvas.getContext('2d')?.drawImage(
          frameCanvas, 0, phoneTile.y, phoneTile.size, phoneTile.size, 0, 0, phoneTile.size, phoneTile.size,
        );
        let tileRun: Promise<unknown> = Promise.resolve();
        const tileRaw = await lockedRun(ortLockRef.current, () => {
          const work = runSession(ort, cocoSession, manifest.phone, tileCanvas, phoneTile.size, phoneTile.size);
          tileRun = work;
          return withInferenceTimeout(work);
        }, () => tileRun, { withinMs: RUNTIME_LOCK_WAIT_MS, onTimeout: () => new InferenceTimeoutError() });
        if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
        phoneDetections = tileRaw
          ? mapTileDetections(decodeDetections(tileRaw, manifest.phone, 'phone', new Set([67])), phoneTile)
          : [];
        stageTimingRef.current.inference += monotonicNow() - tileStarted;
      }

      // Dark wallets and held cards get tight COCO phone boxes; a crop classifier
      // drops only the ones it is confident are a purse, card or bill. Any
      // failure keeps every box, i.e. falls back to the unverified detector.
      const phoneVerifierSession = sessionsRef.current.phoneVerifier;
      const verifierLifecycle = phoneVerifierLifecycleRef.current;
      if (phoneVerifierSession && verifierLifecycle.usable(phoneVerifierSession) && phoneDetections.length) {
        try {
          const verifierRuns: Promise<unknown>[] = [];
          const verified = await lockedRun(ortLockRef.current, () => verifyPhones(
            ort, phoneVerifierSession, manifest.phoneVerifier, frameCanvas, phoneDetections, {
              isCurrent: () => isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)
                && sessionsRef.current.phoneVerifier === phoneVerifierSession
                && verifierLifecycle.usable(phoneVerifierSession),
              onRun: (run) => {
                verifierRuns.push(run);
                verifierLifecycle.track(phoneVerifierSession, run);
              },
            },
          ), () => Promise.allSettled(verifierRuns), {
            withinMs: RUNTIME_LOCK_WAIT_MS,
            onTimeout: () => new InferenceTimeoutError(),
          });
          phoneDetections = verified.kept;
        } catch (error) {
          if (error instanceof PhoneVerifierTimeoutError) {
            // The run is still executing and cannot be cancelled. Turn the
            // verifier off for the document: every adopted session is retired and
            // freed once its own runs settle, and whatever verifier the current
            // camera holds (even one loaded after a restart) leaves the set.
            verifierLifecycle.quarantine();
            if (sessionsRef.current.phoneVerifier) {
              delete sessionsRef.current.phoneVerifier;
              delete modelHashRef.current.phoneVerifier;
              setLoadedModels(Object.keys(sessionsRef.current).length);
            }
            // Its native run is still executing inside the one runtime COCO also
            // needs, and nothing can cancel it: carrying on would leave the next
            // frame queued behind it while the screen claimed to be monitoring.
            // Stop exactly like a timed-out COCO run (quarantine, reload).
            throw new InferenceTimeoutError();
          }
          // The shared runtime is wedged (lock wait expired): same stop path, never swallowed.
          if (error instanceof InferenceTimeoutError) throw error;
          if (!(error instanceof PhoneVerifierCancelledError)) {
            console.warn('Bộ kiểm tra điện thoại lỗi ở khung này; giữ nguyên các box điện thoại.', error);
          }
        }
      }
      // A failed verifier can also settle after stop/restart. Neither outcome
      // may let the previous camera frame update the active run's trackers.
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;

      if (phoneTile) {
        phoneTileRef.current = recordPhoneTileScan(
          phoneTileRef.current, phoneDetections, phoneTiles(frameWidth, frameHeight).length, sample.captureTime,
        );
        phoneDetections = phoneTileRef.current.confirmed;
      } else if (tiling && phoneDetections.length) {
        phoneTileRef.current = createPhoneTileState();
      } else if (tiling) {
        phoneDetections = heldPhoneTileDetections(phoneTileRef.current, sample.captureTime);
      }

      // A stopped verifier must not overwrite the new camera's stage timing.
      // Include classification only after confirming this frame still owns it.
      stageTimingRef.current.decode = monotonicNow() - decodeStarted;

      const deduped = deduplicatePeople(
        inferCoarsePosture(postureRaw, 2.3, { width: frameWidth, height: frameHeight }, {
          deskCamera: deskMode,
          bottomCutStanding: isPhoneOrTablet(navigator),
          fallMonitoring: process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1' && actionShadowRef.current !== null,
        }),
      );
      // From here the frame contributes evidence, so a later reset has something
      // real to throw away again.
      trackersClearedRef.current = false;
      // Joints decide where the pose worker has a fresh verdict for that track;
      // everywhere else the box heuristic does, as it always has.
      const stabilized = stabilizePostureDetections(
        postureStabilizerRef.current, deduped, sample.captureTime,
        (trackId) => poseClientRef.current?.verdictFor(trackId, sample.captureTime) ?? null,
      );
      postureStabilizerRef.current = stabilized.state;
      // Compact overlay label; recognition and its assumption flag stay unchanged.
      cachedPostureRef.current = stabilized.people.map((person) => (
        person.deskAssumedSitting && person.posture === 'unknown' && person.postureSource === 'box'
          ? { ...person, label: 'Ngồi' }
          : person));

      if (!phoneDetections.length && sessionsRef.current.phoneFallback && cycleRef.current % 2 === 0) {
        const fallbackSession = sessionsRef.current.phoneFallback;
        let fallbackRun: Promise<unknown> = Promise.resolve();
        const fallbackRaw = await lockedRun(ortLockRef.current, () => {
          const work = runModel(
            ort, fallbackSession, manifest.phoneFallback,
            frameCanvas, frameWidth, frameHeight, 'phoneFallback', new Set([0, 67]),
          );
          fallbackRun = work;
          return withInferenceTimeout(work);
        }, () => fallbackRun, { withinMs: RUNTIME_LOCK_WAIT_MS, onTimeout: () => new InferenceTimeoutError() });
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
      // Box motion at the detector's own cadence: a standing person whose box drops
      // fast and stays low for 2 s. Shown as "cần kiểm tra" only; never an event.
      const fastDropHints = fastDropRef.current.push(
        sample.captureTime / 1000,
        people.flatMap((person) => person.trackId === undefined ? []
          : [{ trackId: person.trackId, box: [person.x1, person.y1, person.x2, person.y2] as const }]),
        postureRaw.map((box) => [box.x1, box.y1, box.x2, box.y2, box.score] as const),
      );
      const fastDropStatus = fastDropRef.current.status();
      setFastDropView((previous) => nextFastDropView(previous, fastDropStatus, fastDropHints, Date.now()));

      // --- Pose ---------------------------------------------------------------
      // Offered with what the box heuristic alone said about each person, so the
      // diagnostics compare two answers about the same pixels. The verdict comes
      // back through verdictFor() above, on a later frame, and only while fresh.
      poseClientRef.current?.offer(frameCanvas, {
        generation,
        frameId: sample.frameId,
        captureTime: sample.captureTime,
        width: frameWidth,
        height: frameHeight,
      }, selectPoseTargets(
        people.map((person) => ({ ...person, posture: person.boxPosture ?? person.posture })),
        { width: frameWidth, height: frameHeight },
      ));

      // --- Known people: face first, clothing afterwards --------------------
      // Offered, not awaited, like the knife worker. Names are decided over
      // several runs by lib/ai/person-identity.ts, never from one frame.
      latestPeopleRef.current = { captureTime: sample.captureTime, frameWidth, frameHeight, people };
      const faceClient = faceClientRef.current;
      if (faceClient) {
        faceClient.identity.retain(trackedIds(postureStabilizerRef.current.tracker), sample.captureTime);
        for (const person of people) {
          if (typeof person.trackId === 'number') faceClient.identity.observePosition(person.trackId, person, sample.captureTime);
        }
        if (faceClient.readyForFrame()) {
          const nativeWidth = video.videoWidth || frameWidth;
          const nativeHeight = video.videoHeight || frameHeight;
          const targets = planFaceTargets(people, nativeWidth / frameWidth, nativeWidth, nativeHeight,
            (trackId) => {
              const identity = faceClient.identity.identityOf(trackId);
              return identity?.kind !== 'known' || identity.source !== 'face' || identity.contested === true;
            },
            (trackId) => faceClient.lastScanAt(trackId),
            (trackId) => poseClientRef.current?.skeletonFor(trackId, sample.captureTime) ?? null);
          if (targets.length) {
            const trackingEpoch = faceClient.trackingEpoch;
            void createImageBitmap(video)
              .then((bitmap) => {
                if (faceClientRef.current === faceClient && isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
                  faceClient.offer(bitmap, sample.captureTime, targets, trackingEpoch);
                } else bitmap.close();
              })
              .catch(() => { /* a frame the browser cannot snapshot is simply skipped */ });
          }
        }
        // Bodies: every clean person crop, in a worker of its own (OSNet re-ID).
        if (faceClient.body.readyForFrame()) {
          const nativeWidth = video.videoWidth || frameWidth;
          const nativeHeight = video.videoHeight || frameHeight;
          const bodyTargets = planBodyTargets(people, nativeWidth / frameWidth, nativeWidth, nativeHeight,
            (trackId) => faceClient.body.lastBodyAt(trackId));
          if (bodyTargets.length) {
            const trackingEpoch = faceClient.trackingEpoch;
            void createImageBitmap(video)
              .then((bitmap) => {
                if (faceClientRef.current === faceClient && isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) {
                  faceClient.body.offer(bitmap, sample.captureTime, bodyTargets, trackingEpoch);
                } else bitmap.close();
              })
              .catch(() => { /* skipped, like the face frame */ });
          }
        }
      }

      // --- Standalone knife detector, in its own WASM worker ---------------
      // Offered, not awaited: the detector takes ~500-600ms and this loop runs
      // every ~100ms. The client drops the frame when a run is still out, so
      // the newest frame always wins and no queue can form. Nothing here can
      // slow or fail the WebGPU pipeline above.
      // It looks at each person's reach region rather than the whole frame:
      // on this camera a held knife is 10-20 px in a whole-frame scan, where
      // knife-v2 misses a large share of them (app/knife-regions.ts).
      const knifeClient = knifeClientRef.current;
      const knifeManifest = manifestRef.current?.knife;
      if (knifeClient && knifeManifest && knifeClient.readyForFrame()) {
        const sourceWidth = knifeSource.width;
        const sourceHeight = knifeSource.height;
        knifeClient.offer(knifeSource, {
          generation,
          frameId: sample.frameId,
          mediaTime: sample.mediaTime,
          captureTime: sample.captureTime,
          sourceWidth,
          sourceHeight,
          frameWidth,
          frameHeight,
        }, planKnifeRegions({
          people,
          frameWidth,
          frameHeight,
          sourceWidth,
          sourceHeight,
          inputSize: knifeManifest.inputSize,
          maxRegions: knifeClient.regionBudget(),
          rotation: knifeClient.scanCount(),
        }));
      }
      // null means the worker has not answered about a frame this recent. That
      // is "not assessed", and applyDecision() reports it as such — never as an
      // all-clear from a detector that did not look.
      const knifeScan = knifeClient?.freshResult(sample.captureTime, generation) ?? null;
      knifeAssessedRef.current = knifeScan !== null;
      // A knife counts as present once two scans within three have found it in
      // the same place. Counted per worker scan, not per read of the newest one.
      // Knife boxes are no longer dropped for sitting on a phone box: on the
      // office camera the "phones" under them were blades the COCO model
      // misread (reports/coco-detector-yolo26s-20261012.md). The reverse
      // applies below, to phones on a confirmed knife.
      const knifeRawCandidates = knifeScan
        ? filterKnifeDetections(knifeScan.detections, manifestRef.current?.knife?.threshold)
        : [];
      const knifeCandidates = knifeRawCandidates;
      knifeScanRef.current = confirmAcrossScans(knifeScanRef.current, knifeScan && {
        frameId: knifeScan.frameId,
        detections: knifeCandidates,
      }, 0.22);
      const freshKnives = [...knifeScanRef.current.confirmed];
      // Visible hands from a recent pose run decide "held" where they can
      // (lib/ai/hand-evidence.ts); without them the box rule stands.
      const handsFor = (trackId: number) => poseClientRef.current?.handsFor(trackId, sample.captureTime) ?? null;
      const knifeObservations = describeKnives(freshKnives, people, handsFor);
      if (knifeScan) {
        knifeFunnelRef.current = recordKnifeScan(knifeFunnelRef.current, {
          frameId: knifeScan.frameId,
          maxScore: knifeScan.maxScore,
          regions: knifeScan.regions,
          candidates: knifeCandidates.length,
          rawCandidates: knifeRawCandidates.length,
          confirmed: freshKnives.length,
          held: knifeObservations.filter((item) => item.association === 'held_candidate').length,
        });
      }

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
      // A phone box on a confirmed knife is that knife: the COCO model calls
      // blades phones, the knife model does not call phones knives as often.
      const phonesSeen = dropPhonesOnKnives(phones, freshKnives);
      const phoneObservations = describePhones(phonesSeen, people, handsFor);
      const overlay: readonly Detection[] = Object.freeze([...people, ...phonesSeen, ...freshKnives]);
      const named = faceClientRef.current
        ? identityOverlay(overlay, (trackId) => faceClientRef.current?.identity.identityOf(trackId) ?? null)
        : overlay;
      const frameResult = buildFrameResult(sample, frameCanvas, frameWidth, frameHeight, named);

      const decideStarted = monotonicNow();
      const observation = buildObservation(sample, {
        quality: { compromised: false, reason: 'ok' },
        people: describePeople(people, postureStabilizerRef.current, (trackId) => {
          const identity = faceClientRef.current?.identity.identityOf(trackId) ?? null;
          return isRecognised(identity) ? identity.name : undefined;
        }),
        phones: phoneObservations,
        knives: knifeObservations,
        intrusionTrackIds,
        intrusionEntries,
      });
      const evaluated = evaluateFrame(decisionRef.current, observation, DEFAULT_DECISION_OPTIONS);
      decisionRef.current = evaluated.state;
      stageTimingRef.current.decide = monotonicNow() - decideStarted;

      for (const event of evaluated.decision.events) deliverEvent(event, frameResult);
      const trialNow = monotonicNow();
      const trial = actionShadowRef.current?.snapshot(trialNow) ?? null;
      if (process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1') {
        const fall = confirmedFallAlert(trial, observation, fallAlertEpisodeRef.current);
        if (fall) {
          fallAlertEpisodeRef.current = fall.episode;
          if (fallNotificationRef.current) deliverEvent(fall.event, frameResult);
        }
      } else {
        const step = newFallEvents(trial?.fallPreview || trial?.fallModel === 'v2' ? null : trial?.summary ?? null, webFallCursorRef.current);
        webFallCursorRef.current = step.cursor;
        if (fallNotificationRef.current) {
          for (const fall of step.events) {
            deliverEvent({ ...fallTrialAlert(fall, sample, ACTION_SHADOW_MODEL.sha256), reminder: false }, frameResult);
          }
        }
      }
      applyDecision(evaluated.decision, sample);
      setPostureState(describePostureState(people));
      // Everything above has already happened: the alert is delivered and the
      // dashboard is updated before the collector is asked anything. It returns
      // void, is never awaited and cannot throw, so a dataset it fails to build
      // costs nothing here. The thumbnail getter is the alert's own, so a frame
      // that raised an event and was also selected is encoded once, and a frame
      // that did neither is never encoded.
      collectActiveLearningSamples(sample, overlay, frameWidth, frameHeight, frameResult.thumbnail);
      // A frame scored end to end is the only proof the engine still works.
      inferenceFailuresRef.current = 0;
      const recoveredFrameError = frameErrorRef.current;
      frameErrorRef.current = null;
      if (recoveredFrameError !== null) {
        setError((current) => clearRecoveredFrameError(current, recoveredFrameError));
      }

      const drawStarted = monotonicNow();
      context.clearRect(0, 0, frameWidth, frameHeight);
      const trialOverlay = actionTrialOverlay(named, trial, trialNow, actionPersonName);
      faceRecognition.updateBody(
        frameWidth, frameHeight, sample.captureTime, people, trialOverlay, evaluated.state,
        phoneObservations, knifeObservations, intrusionTrackIds,
      );
      drawDetections(context, trialOverlay);
      overlayDrawnAtRef.current = monotonicNow();
      if (zoneConfigRef.current.enabled) {
        drawIntrusionZone(context, zoneConfigRef.current.polygon, frameWidth, frameHeight, intrusionTrackIds.length > 0);
      }
      stageTimingRef.current.draw = monotonicNow() - drawStarted;

      reschedule(backendRef.current === 'CPU' ? 350 : 90);
    } catch (reason) {
      if (!isInferenceRunCurrent(runningRef.current, generation, runGenerationRef.current)) return;
      // The full text stays here, where a developer can read it. What reaches
      // the banner is written for the person watching the cameras.
      console.error(reason);
      const frameError = operatorFrameError(reason);
      frameErrorRef.current = frameError;
      setError(frameError);
      // The overlay describes a frame this cycle failed to score. Leaving it up
      // would keep drawing conclusions about video that has moved on, which is
      // exactly what a repeated inference failure looked like on screen: boxes
      // standing still over a picture that was still changing.
      const failedCanvas = canvasRef.current;
      const failedContext = failedCanvas && context2dOf(failedCanvas);
      if (failedCanvas && failedContext) clearOverlay(failedContext, failedCanvas.width, failedCanvas.height);
      if (reason instanceof InferenceTimeoutError) {
        // Promise.race only stops waiting; ONNX is still executing native/WASM
        // work. Do not launch another run and do not release a session out from
        // under it. Quarantine the runtime and require a fresh document.
        inferenceQuarantinedRef.current = true;
        stopCamera(false, false);
        setRunning(false);
        setHeadline('Bộ suy luận không phản hồi');
        setDetail('Đã dừng camera an toàn. Hãy tải lại trang để cấp mới bộ nhớ cho model.');
        setLevel('danger');
        setError('Bộ suy luận vượt quá thời gian chờ; hệ thống không thử chồng thêm khung hình.');
        setLoadingText('Cần tải lại trang để khởi tạo lại bộ suy luận');
        return;
      }
      inferenceFailuresRef.current += 1;
      const recovery = planInferenceRecovery(inferenceFailuresRef.current, inferenceRebuiltRef.current);
      if (recovery !== 'retry') {
        void recoverInferenceEngine(recovery);
        return;
      }
      // A failed frame is not evidence; drop what was accumulated rather than
      // letting the next good frame continue a run that has a hole in it.
      frameClockRef.current = createFrameClock();
      resetTemporalTrackers('INFERENCE_FAILED');
      reschedule(900);
    }
  }

  function context2dOf(canvas: HTMLCanvasElement) {
    return canvas.getContext('2d');
  }

  /** Boxes on the overlay are a claim about the frame underneath them, so the
   * moment a cycle cannot produce new ones the old ones have to go.
   *
   * Every early return in the loop used to leave the last overlay painted while
   * the video kept playing beneath it — the detections would sit still on a
   * moving picture, which reads as a system that has locked on to something
   * when it has in fact stopped looking. The zone outline is redrawn because it
   * is configuration rather than a detection: it stays true with no inference
   * at all. */
  function clearOverlay(context: CanvasRenderingContext2D, frameWidth: number, frameHeight: number) {
    context.clearRect(0, 0, frameWidth, frameHeight);
    overlayDrawnAtRef.current = 0;
    if (zoneConfigRef.current.enabled) {
      drawIntrusionZone(context, zoneConfigRef.current.polygon, frameWidth, frameHeight, false);
    }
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
      modelVersion: detectorModelVersion(),
      configVersion: DECISION_CONFIG_VERSION,
    };
  }

  /** Identity of the weights behind person/phone decisions. The phone verifier
   * changes which phone boxes survive, so it is part of that identity when loaded. */
  function detectorModelVersion() {
    const coco = modelHashRef.current.phone;
    if (!coco) return MODEL_ASSET_VERSION;
    const verifier = sessionsRef.current.phoneVerifier ? modelHashRef.current.phoneVerifier : null;
    return `coco@sha256:${coco.slice(0, 16)}${verifier ? `+phoneVerifier@sha256:${verifier.slice(0, 16)}` : ''}`;
  }

  /** Hand this frame's detections to the collector.
   *
   * Only `phone` and `knife` boxes become candidates. People are excluded: they
   * are by far the most numerous class and the least informative per sample, and
   * a queue full of "a person, 0.34" is a queue nobody works through.
   *
   * Thresholds come from the manifest the runtime actually loaded, through
   * `normalizeManifest`, so a sample records the number the decision was really
   * made against rather than the vestigial one on disk. */
  function collectActiveLearningSamples(
    sample: FrameSample,
    detections: readonly Detection[],
    frameWidth: number,
    frameHeight: number,
    thumbnail: () => string | undefined,
  ) {
    if (!RUNTIME_FEATURES.activeLearning) return;
    const manifest = manifestRef.current;
    if (!manifest) return;
    const { cameraId } = activeCameraIdentity();
    activeLearning.collect({
      cameraId,
      sourceType: videoSource === 'rtsp' ? 'rtsp' : videoSource === 'imou' ? 'imou' : 'webcam',
      capturedAtMs: sample.captureTime,
      capturedAt: new Date().toISOString(),
      modelVersion: detectorModelVersion(),
      frameWidth,
      frameHeight,
      frameQuality: 'ok',
      predictions: describeObjectPredictions({
        detections,
        groups: ['phone', 'knife'],
        thresholds: { phone: manifest.phone.threshold, knife: manifest.knife.threshold },
        frameWidth,
        frameHeight,
        frameQuality: 'ok',
        ...summarizeRejections(rejectionsRef.current, cameraId, Date.now()),
      }),
    }, thumbnail);
  }

  function buildFrameResult(
    sample: FrameSample,
    frameCanvas: HTMLCanvasElement,
    width: number,
    height: number,
    detections: readonly Detection[],
  ): FrameResult {
    const draw = frameCanvasDrawRef.current;
    const isCurrent = () => frameCanvasDrawRef.current === draw && frameCanvasRef.current === frameCanvas;
    return {
      sample,
      width,
      height,
      detections,
      thumbnail: lazyFrameImage(
        () => renderFrameImage(frameCanvas, detections, EVIDENCE_MAX_WIDTH, 0.72),
        isCurrent,
      ),
      datedThumbnail: (stamp) => isCurrent()
        ? renderFrameImage(frameCanvas, detections, EVIDENCE_MAX_WIDTH, 0.72, stamp)
        : undefined,
      fullFrame: collectFullFramesRef.current
        ? lazyFrameImage(() => renderFrameImage(frameCanvas, [], Math.max(width, 1), 0.92), isCurrent)
        : NO_FRAME_IMAGE,
    };
  }

  function describePostureState(people: readonly Detection[]) {
    if (!people.length) {
      const fusion = fuseCameraWithWifi(0, wifiSampleRef.current);
      return fusion.cameraBlindSpot && wifiSampleRef.current
        ? wifiSampleRef.current.motion >= 0.25
          ? `CSI: có chuyển động ngoài khung · ${Math.round(wifiSampleRef.current.motion * 100)}%`
          : 'CSI: có người trong 2 phút gần nhất, ngoài khung'
        : 'Không thấy người';
    }
    const best = [...people].sort((a, b) => b.score - a.score)[0];
    const posture = postureOf(best);
    const label = posture === 'unknown'
      ? best.postureSource === 'pose-not-upright' ? 'Chưa rõ tư thế (thân không thẳng)' : 'Chưa rõ tư thế'
      : `${best.label}${best.postureSource === 'pose' ? ' (theo khớp xương)' : ''}`;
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
    persistHistory(() => withDeadline((signal) => fetch('/api/alerts', { method: 'DELETE', credentials: 'same-origin', signal }), 20_000));
  }

  function reviewAlert(item: AlertRecord, verdict: FeedbackVerdict, reasons: FeedbackReason[] = []) {
    const updated = updateAlertFeedback(item, verdict, reasons) as AlertRecord;
    historyMutationRef.current += 1;
    setHistory((previous) => previous.map((entry) => entry.id === item.id ? updated : entry));
    setEvidencePreview(updated);
    persistHistory(() => withDeadline((signal) => fetch(`/api/alerts/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdict, reasons }),
      signal,
    }), 20_000));
  }

  function exportReviewedDataset() {
    const content = buildReviewedDatasetJsonl(history);
    if (!content) return;
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `visionai-reviewed-${new Date().toISOString().slice(0, 10)}.jsonl`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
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

  const wifiStatusLabel = !RUNTIME_FEATURES.wifiSensing ? 'TẠM TẮT ĐỂ ỔN ĐỊNH' : wifi.status === 'connected'
    ? wifi.sample ? 'ĐANG NHẬN CSI' : wifi.lastSample ? 'MẤT DỮ LIỆU' : 'CHỜ DỮ LIỆU CSI'
    : wifi.status === 'connecting' ? 'ĐANG KẾT NỐI'
      : wifi.status === 'unsupported' ? 'KHÔNG HỖ TRỢ'
        : wifi.status === 'error' ? 'MẤT KẾT NỐI'
          : 'CHƯA KẾT NỐI';
  // With no USB board and no live view, the server's own detection is still
  // running on the board's posts; say what it concluded instead of "not connected".
  const serverWifi = wifi.serverMonitor?.monitors.find((monitor) => monitor.enabled && monitor.state !== null) ?? null;
  const serverWifiLabel = serverWifi
    ? `Máy chủ · ${serverWifi.state === 'SIGNAL LOST' ? 'mất tín hiệu board' : serverWifi.presence ? 'có người' : 'không thấy chuyển động'}${serverWifi.armed ? ' · đang canh gác' : ''}`
    : null;
  const wifiStateLabel = wifi.mode === 'simulation' && !wifi.sample ? 'SIMULATION · đang hiệu chuẩn'
    : wifi.sample
    ? `${wifi.mode === 'simulation' ? 'Mô phỏng · ' : 'CSI thử nghiệm · '}${wifi.sample.presence ? 'có tín hiệu' : 'không có tín hiệu'} · ${Math.round(wifi.sample.confidence * 100)}%`
    : wifi.status === 'connected'
      ? wifi.lastSample ? 'Mẫu CSI đã hết hạn' : 'Đang chờ ESP32 gửi dữ liệu'
      : serverWifiLabel ?? wifiStatusLabel;
  const monitorStatus = describeMonitorStatus({ running, loading, error, feedStalled });
  // Where the pixels go, stated per source: Imou video crosses Imou's cloud,
  // so no source-independent "processed privately" claim is made anywhere.
  const sourceSummary = videoSource === 'imou'
    ? { short: 'Imou Cloud', processing: 'Video đi qua máy chủ Imou; nhận diện chạy trên trình duyệt này.' }
    : videoSource === 'rtsp'
      ? { short: 'RTSP', processing: 'Video đi từ camera qua ứng dụng Desktop trên máy này; nhận diện chạy trên máy này.' }
      : { short: 'Webcam', processing: 'Video và nhận diện ở lại trên máy này.' };
  const deviceName = videoSource === 'imou'
    ? 'Camera Imou đã cấu hình'
    : videoSource === 'rtsp'
      ? rtspCameras.find((camera) => camera.id === selectedRtspId)?.name ?? 'Chưa chọn camera RTSP'
      : webcamName(cameras, selectedCameraId);

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand-mark" aria-hidden="true">V</div>
        <div className="brand">
          <strong>VisionAI</strong>
          <span>Control Desk</span>
        </div>
        <h1 className="topbar-title">Trung tâm giám sát</h1>
        <div className="topbar-meta">
          <span className="source-chip">Nguồn: {sourceSummary.short}</span>
          <span className={`monitor-chip ${monitorStatus.state}`} role="status">{monitorStatus.label}</span>
          <button type="button" className="logout-button" onClick={logout}>Đăng xuất</button>
        </div>
      </header>

      <div className="dashboard">
        <section className="camera-card" aria-labelledby="camera-heading">
          <div className="card-heading">
            <div>
              <h2 id="camera-heading">Camera trực tiếp</h2>
              <p className="card-kicker">{deviceName} · {sourceSummary.short}</p>
            </div>
            <span className={`live-pill ${monitorStatus.state}`}>{monitorStatus.label}</span>
          </div>

          <div className="camera-stage">
            <video
              ref={videoRef}
              muted
              playsInline
              className={running ? 'source-video visible' : 'source-video'}
            />
            <canvas ref={canvasRef} className={running ? 'camera-canvas visible' : 'camera-canvas'} />
            <canvas ref={faceRecognition.faceOverlayRef} aria-hidden="true"
              className={running && faceRecognition.enabled ? 'camera-canvas face-camera-canvas visible' : 'camera-canvas face-camera-canvas'} />
            {!running && (
              <div className="camera-placeholder">
                <div className="camera-icon" aria-hidden="true">{loading ? <span className="spinner" /> : '▣'}</div>
                <h3>{loading ? 'Đang chuẩn bị nhận diện' : error ? 'Camera chưa chạy được' : 'Chọn nguồn camera để bắt đầu'}</h3>
                <p>{loading
                  ? loadingText
                  : error
                    ? 'Lý do nằm ngay dưới hàng điều khiển.'
                    : videoSource === 'imou'
                      ? 'Bật camera để kết nối Imou Cloud và tải model vào trình duyệt.'
                      : 'Bật camera để xin quyền camera và tải model vào trình duyệt.'}</p>
              </div>
            )}
          </div>

          {running && (
            <div className={`status-overlay ${level}`}>
              <span>{level === 'danger' ? 'Nguy hiểm' : level === 'warning' ? 'Cảnh báo' : 'Đang theo dõi'}</span>
              <div><strong>{headline}</strong><small>{detail}</small></div>
            </div>
          )}

          <CameraControls
            videoSource={videoSource}
            onVideoSourceChange={setVideoSource}
            isDesktop={isDesktop}
            running={running}
            loading={loading}
            cameras={cameras}
            selectedCameraId={selectedCameraId}
            onSelectedCameraIdChange={(deviceId) => {
              webcamChoiceReasonRef.current = 'explicit';
              setSelectedCameraId(deviceId);
            }}
            rtspCameras={rtspCameras}
            selectedRtspId={selectedRtspId}
            onSelectedRtspIdChange={setSelectedRtspId}
            loadedModels={loadedModels}
            totalModels={totalModels}
            backend={backend}
            fps={fps}
            onStartCamera={startCamera}
            onStopCamera={() => stopCamera()}
            onScanFace={startFaceScan}
          />
          {error && <div className="error-banner" role="alert">{error}</div>}
          {RUNTIME_FEATURES.actionShadow && (
            <ActionTrialPanel enabled={actionTrialEnabled} running={running} loading={loading}
              stalled={feedStalled} snapshot={actionTrialSnapshot} onEnabledChange={setActionTrialEnabled}
              nameForTrack={actionPersonName} fallPreview={fallPreview} onFallPreviewChange={setFallPreview}
              fallModelV2={fallModelV2} onFallModelV2Change={setFallModelV2}
              fallNotifications={fallNotifications}
              onFallNotificationsChange={changeFallNotifications} fastDrop={fastDropView} />
          )}
          <div ref={knownPeoplePanelRef}>
          <KnownPeoplePanel
            people={knownPeople}
            running={running}
            status={faceState}
            captureFromCamera={() => {
              const video = videoRef.current;
              if (!running || !video) return Promise.resolve({ embedding: null, reason: 'Bật camera trước khi chụp mẫu.' });
              return captureFace(() => createImageBitmap(video));
            }}
            captureFromFile={(file) => captureFace(() => createImageBitmap(file))}
            captureVideo={(onProgress) => {
              const video = videoRef.current;
              if (!running || !video) return Promise.resolve({ embeddings: [], bodyEmbeddings: [], reason: 'Bật camera trước khi quay.' });
              return captureEnrollmentVideo({ video, client: enrollmentClient(), latestPeople: () => latestPeopleRef.current, now: monotonicNow, onProgress });
            }}
            onEnroll={({ name, consentNote, embeddings, bodyEmbeddings }) => knownPeopleRequest('/api/known-people', 'POST',
              { name, consent: true, consentNote, embeddings, ...(bodyEmbeddings.length ? { bodyEmbeddings } : {}) })}
            onAddSamples={(personId, embeddings, bodyEmbeddings) => knownPeopleRequest(`/api/known-people/${encodeURIComponent(personId)}`, 'PATCH',
              { ...(embeddings.length ? { embeddings } : {}), ...(bodyEmbeddings.length ? { bodyEmbeddings } : {}) })}
            onDelete={(personId) => knownPeopleRequest(`/api/known-people/${encodeURIComponent(personId)}`, 'DELETE')}
          />
          </div>
          {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL !== '1' && <MessengerPanel />}
          {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1' && faceRecognition.profiles.length > 0 && (
            <FaceRecognitionPanel running={running} recognition={faceRecognition} panelRef={facePanelRef} />
          )}
          {videoSource === 'webcam' && (
            <label className="desk-camera-toggle">
              <input
                type="checkbox"
                checked={deskCamera}
                disabled={running || loading}
                onChange={(event) => changeDeskCamera(event.target.checked)}
              />
              <span>
                Webcam đặt trên bàn, người ngồi trước máy (người ở gần, thấy đầu và bị cắt ở mép dưới được tính là đang ngồi).
                Tắt nếu camera USB nhìn toàn phòng.
              </span>
            </label>
          )}
          {running && (
            <div className="capture-row">
              <button type="button" onClick={downloadReviewFrame}>Lưu ảnh gốc để gán nhãn</button>
              {reviewDownload && <a href={reviewDownload.url} download={reviewDownload.name}>Tải ảnh gốc vừa chụp</a>}
              {captureNotice && <p role="status">{captureNotice}</p>}
            </div>
          )}
          {isDesktop && videoSource === 'rtsp' && (
            // Open while there is no camera to pick; it folds away once one is added.
            <details className="fold fold-inline" open={rtspCameras.length === 0 || undefined}>
              <summary>Thêm và kiểm tra camera RTSP / ONVIF</summary>
              <RtspCameraPanel
                rtspCameras={rtspCameras}
                running={running}
                cameraAction={cameraAction}
                rtspError={rtspError}
                onTestCamera={(id) => { void testSavedCamera(id); }}
                onRemoveCamera={(id) => { void removeRtspCamera(id); }}
                onvifCameras={onvifCameras}
                onScanOnvif={() => { void scanOnvif(); }}
                onvifDraft={onvifDraft}
                onOnvifDraftChange={setOnvifDraft}
                onAddOnvifCamera={() => { void addOnvifCamera(); }}
                rtspDraft={rtspDraft}
                onRtspDraftChange={setRtspDraft}
                onAddRtspCamera={() => { void addRtspCamera(); }}
              />
            </details>
          )}
        </section>

        <aside className="side-column" aria-label="Tình trạng và cảnh báo">
          <SystemStatePanel
            level={level}
            headline={headline}
            detail={detail}
            postureState={postureState}
            poseShadowState={poseShadowState}
            actionShadowState={actionShadowState}
            phoneState={phoneState}
            dangerState={dangerState}
            knifeState={knifeState}
            intrusionState={intrusionState}
            cameraQualityState={cameraQualityState}
            frameState={frameState}
            modelRegistryState={modelRegistryState}
            perfState={perfState}
            deliveryState={deliveryState}
            wifiStateLabel={wifiStateLabel}
            collectFullFrames={collectFullFrames}
            onCollectFullFramesChange={persistEvidenceCollection}
            fullFrameLimit={EVIDENCE_FULL_FRAME_LIMIT}
            loadingText={loadingText}
          />

          <AlertHistoryPanel
            history={history}
            historyNotice={historyNotice}
            onPreview={setEvidencePreview}
            onSaveClip={(item) => { void saveClip(item); }}
            onClearHistory={clearHistory}
            onExportReviewed={exportReviewedDataset}
          />
        </aside>
      </div>

      <div className="details-grid">
        <details className="fold">
          <summary>
            Vùng giám sát
            <span className={zoneConfig.enabled ? 'fold-state on' : 'fold-state'}>{zoneConfig.enabled ? 'Đang bật' : 'Đang tắt'}</span>
          </summary>
          <div className="fold-body">
            <IntrusionZonePanel
              zoneConfig={zoneConfig}
              onToggleEnabled={toggleIntrusionZone}
              zoneDraft={zoneDraft}
              onZoneDraftChange={setZoneDraft}
              zoneError={zoneError}
              onSave={saveIntrusionZone}
            />
          </div>
        </details>

        <details className="fold">
          <summary>
            Năng lực nhận diện và chẩn đoán
            {DISABLED_RUNTIME_FEATURE_LABELS.length > 0 && <span className="fold-state">Chế độ ổn định</span>}
          </summary>
          <div className="fold-body">
            <CapabilityRulesPanel />

            <div className="privacy-panel">
              <div className="shield" aria-hidden="true">i</div>
              <div>
                <strong>Nơi xử lý · {sourceSummary.short}</strong>
                <p>{sourceSummary.processing} Cảnh báo và ảnh thu nhỏ được lưu {process.env.NEXT_PUBLIC_VISIONAI_DESKTOP_LOCAL === '1'
                  ? 'trên máy này.'
                  : 'trên máy chủ VisionAI.'}</p>
              </div>
            </div>

            {DISABLED_RUNTIME_FEATURE_LABELS.length > 0 && (
              <div className="privacy-panel">
                <div className="shield" aria-hidden="true">!</div>
                <div>
                  <strong>Chế độ ổn định đang bật</strong>
                  <p>Tạm tắt: {DISABLED_RUNTIME_FEATURE_LABELS.join(', ')}. Camera, nhận diện và cảnh báo vẫn hoạt động.</p>
                </div>
              </div>
            )}

            {RUNTIME_FEATURES.wifiSensing && (
              <WifiSensingPanel
                status={wifi.status}
                statusLabel={wifiStatusLabel}
                sample={wifi.sample}
                lastSample={wifi.lastSample}
                error={wifi.error}
                supported={wifi.supported}
                mode={wifi.mode}
                scenario={wifi.scenario}
                metrics={wifi.metrics}
                lastPacketAgeMs={wifi.lastPacketAgeMs}
                lastMotionAgeMs={wifi.lastMotionAgeMs}
                history={wifi.history}
                onConnect={() => { void wifi.connect(); }}
                onReconnect={() => { void wifi.reconnect(); }}
                onDisconnect={() => { void wifi.disconnect(); }}
                onSimulation={() => { void wifi.startSimulation(); }}
                onScenarioChange={wifi.changeScenario}
                onCalibrate={wifi.calibrate}
                pairing={wifi.pairing}
                remoteDevice={wifi.remoteDevice}
                remoteSeenAgeMs={wifi.remoteSeenAgeMs}
                remoteAvailable={wifi.remoteAvailable}
                onPair={() => { void wifi.pairOverUsb(); }}
                onWatchRemote={(device) => { void wifi.startRemote(device); }}
                serverMonitor={wifi.serverMonitor}
                monitorError={wifi.monitorError}
                onChangeMonitor={(device, change) => { void wifi.changeMonitor(device, change); }}
                onAdoptBoard={(handle) => { void wifi.adoptBoard(handle); }}
                now={wifi.now}
              />
            )}
          </div>
        </details>
      </div>

      {RUNTIME_FEATURES.activeLearning && (
        <AiReviewPanel
          candidates={activeLearning.candidates}
          counts={activeLearning.counts}
          notice={activeLearning.notice}
          collectorState={activeLearning.collectorState}
          busyId={activeLearning.busyId}
          correctedLabels={activeLearning.correctedLabels}
          onCorrectedLabelChange={activeLearning.setCorrectedLabel}
          onReview={(id, status) => { void activeLearning.review(id, status); }}
          onRefresh={() => { void activeLearning.refresh(); }}
          onExport={() => { void activeLearning.exportDataset(); }}
        />
      )}

      {RUNTIME_FEATURES.modelLab && (
        <ModelLabPanel
          jobs={modelLab.jobs}
          candidates={modelLab.candidates}
          productionMetrics={{}}
          trainTrigger={modelLab.trainTrigger}
          notice={modelLab.notice}
          busyId={modelLab.busyId}
          onAction={(id, action) => { void modelLab.act(id, action); }}
          onRefresh={() => { void modelLab.refresh(); }}
        />
      )}

      {RUNTIME_FEATURES.videoSearch && <VideoSearchPanel />}
      {RUNTIME_FEATURES.voiceAi && <VoiceAiPanel />}

      {evidencePreview && (
        <EvidenceLightbox
          alert={evidencePreview}
          onClose={() => setEvidencePreview(null)}
          onReview={reviewAlert}
        />
      )}
    </main>
  );
}
