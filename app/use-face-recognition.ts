'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { DecisionState, KnifeObservation, PhoneObservation } from '../lib/ai/decision-engine.ts';
import { currentFaceBehavior, type LiveFacePerson } from './face-behaviors.ts';
import { emptyFaceGallery, faceGallerySnapshot, subscribeFaceGallery, updateFaceGallery } from './face-gallery.ts';
import {
  associateFaceTracks, cleanFaceName, faceSimilarity, FaceTrackIdentities, matchFace,
  FACE_MATCH_MAX_AGE_MS, FACE_NAME_LIMIT, FACE_SAMPLES, MAX_FACE_PROFILES,
  type FacePerson, type VisibleFace,
} from './face-identities.ts';
import type { FaceScan, FaceWorkerRequest, FaceWorkerResponse } from './desktop-face-protocol.ts';
import type { Detection } from './vision-base.ts';

type ModelStatus = 'loading' | 'ready' | 'error';
type ScanStatus = 'waiting' | 'none' | 'distant' | 'visible';
type Enrollment = { name: string; vectors: (readonly number[])[]; saving: boolean; timer: ReturnType<typeof setTimeout> };
type FrameJob = {
  id: number;
  captureTime: number;
  width: number;
  height: number;
  enrollment: Enrollment | null;
  discard: boolean;
};
type Channel = {
  worker: Worker;
  ready: boolean;
  sentAt: number;
  sequence: number;
  job: FrameJob | null;
  timer: ReturnType<typeof setTimeout>;
};

const SCAN_INTERVAL_MS = 900;
const ENROLL_INTERVAL_MS = 650;
const BODY_LINK_WINDOW_MS = 1_400;
const EMPTY_LIVE: readonly LiveFacePerson[] = [];
type LiveScan = { captureTime: number; faces: readonly VisibleFace[]; width: number; height: number };
type BodyFrame = { captureTime: number; people: readonly (FacePerson & { behavior: string })[] };

function drawFaces(canvas: HTMLCanvasElement | null, scan: LiveScan | null) {
  const context = canvas?.getContext('2d');
  if (!canvas || !context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!scan) return;
  if (canvas.width !== scan.width) canvas.width = scan.width;
  if (canvas.height !== scan.height) canvas.height = scan.height;
  const names = new Map(faceGallerySnapshot().map(({ id, name }) => [id, name]));
  context.font = '600 17px system-ui';
  context.textBaseline = 'middle';
  context.lineWidth = 2;
  for (const { box, profileId } of scan.faces) {
    const name = profileId ? names.get(profileId) : undefined;
    const x = box.x1 * scan.width;
    const y = box.y1 * scan.height;
    const right = box.x2 * scan.width;
    const bottom = box.y2 * scan.height;
    context.strokeStyle = name ? '#8fc8bd' : '#e1e8e6';
    context.strokeRect(x, y, right - x, bottom - y);
    if (!name) continue;
    const width = Math.min(scan.width, context.measureText(name).width + 16);
    const left = Math.min(x, scan.width - width);
    const top = bottom + 24 <= scan.height ? bottom : Math.max(0, y - 24);
    context.fillStyle = '#102320';
    context.fillRect(left, top, width, 24);
    context.fillStyle = '#edf1ee';
    context.fillText(name, left + 8, top + 12, Math.max(1, width - 16));
  }
}

function sameRows(a: readonly LiveFacePerson[], b: readonly LiveFacePerson[]) {
  return a.length === b.length && a.every((row, i) => row.trackId === b[i].trackId
    && row.profileId === b[i].profileId && row.behavior === b[i].behavior);
}

export function useFaceRecognition(running: boolean, videoRef: RefObject<HTMLVideoElement | null>) {
  const [enabled, setEnabled] = useState(false);
  const [workerAttempt, setWorkerAttempt] = useState(0);
  const [modelStatus, setModelStatus] = useState<ModelStatus>('loading');
  const [scanStatus, setScanStatus] = useState<ScanStatus>('waiting');
  const [live, setLive] = useState(EMPTY_LIVE);
  const [enrolling, setEnrolling] = useState(false);
  const [notice, setNotice] = useState('');
  const profiles = useSyncExternalStore(subscribeFaceGallery, faceGallerySnapshot, emptyFaceGallery);
  const channelRef = useRef<Channel | null>(null);
  const faceOverlayRef = useRef<HTMLCanvasElement>(null);
  const latestScan = useRef<LiveScan | null>(null);
  const bodyFrame = useRef<BodyFrame | null>(null);
  const [identities] = useState(() => new FaceTrackIdentities());
  const enrollmentRef = useRef<Enrollment | null>(null);

  const publishLive = useCallback(() => {
    const scan = latestScan.current;
    if (!scan) {
      setLive(EMPTY_LIVE);
      return;
    }
    const body = bodyFrame.current;
    const behaviorByFace = new Map<number, string>();
    if (body && Math.abs(body.captureTime - scan.captureTime) <= BODY_LINK_WINDOW_MS
      && performance.now() - body.captureTime <= FACE_MATCH_MAX_AGE_MS) {
      const owners = associateFaceTracks(scan.faces, body.people);
      for (const person of body.people) {
        const face = owners.get(person.trackId);
        if (face) behaviorByFace.set(face.trackId, person.behavior);
      }
    }
    const rows = scan.faces.map(({ trackId, profileId }) => ({
      trackId, profileId, behavior: behaviorByFace.get(trackId) ?? 'Chưa rõ hành vi',
    })).sort((left, right) => left.trackId - right.trackId);
    setLive((previous) => sameRows(previous, rows) ? previous : rows);
  }, []);

  const clearBody = useCallback(() => {
    if (!bodyFrame.current) return;
    bodyFrame.current = null;
    publishLive();
  }, [publishLive]);

  const cancelEnrollment = useCallback((message = '') => {
    if (enrollmentRef.current) clearTimeout(enrollmentRef.current.timer);
    enrollmentRef.current = null;
    setEnrolling(false);
    setNotice(message);
  }, []);

  const clearLive = useCallback(() => {
    const job = channelRef.current?.job;
    if (job) job.discard = true;
    identities.clear();
    latestScan.current = null;
    bodyFrame.current = null;
    drawFaces(faceOverlayRef.current, null);
    setScanStatus('waiting');
    setLive(EMPTY_LIVE);
    if (enrollmentRef.current) cancelEnrollment('Camera đã dừng. Bật camera để quét lại.');
  }, [cancelEnrollment, identities]);

  useEffect(() => {
    if (!enabled || !running) return;
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    let channel: Channel | null = null;
    let frameCallback: number | null = null;
    let lastMediaTime: number | null = null;
    let lastVideoFrameAt = 0;
    const capture = document.createElement('canvas');
    const context = capture.getContext('2d');
    function discardWorker() {
      if (!channel) return;
      clearTimeout(channel.timer);
      channel.worker.terminate();
      if (channelRef.current === channel) channelRef.current = null;
      channel = null;
    }
    function fail() {
      if (disposed) return;
      discardWorker();
      clearLive();
      setModelStatus('error');
      setNotice('Không tải hoặc chạy được model khuôn mặt. Bấm Quét khuôn mặt để thử lại.');
    }
    function registerSample(enrollment: Enrollment, scan: FaceScan) {
      if (enrollmentRef.current !== enrollment || enrollment.saving) return;
      if (scan.faceCount > 1) {
        enrollment.vectors = [];
        setNotice('Chỉ để một người trong khung hình.');
        return;
      }
      const vector = scan.faces[0]?.vector;
      if (!vector) {
        setNotice(`Đã lấy ${enrollment.vectors.length}/${FACE_SAMPLES} mẫu. Nhìn thẳng vào camera, đưa mặt lại gần và giữ đủ sáng.`);
        return;
      }
      if (enrollment.vectors.some((sample) => faceSimilarity(sample, vector) < 0.5)) {
        enrollment.vectors = [vector];
        setNotice('Các mẫu chưa khớp. Giữ nguyên một người rồi thử lại.');
        return;
      }
      enrollment.vectors.push(vector);
      if (enrollment.vectors.length < FACE_SAMPLES) {
        setNotice(`Đã lấy ${enrollment.vectors.length}/${FACE_SAMPLES} mẫu. Xoay mặt nhẹ.`);
        return;
      }
      enrollment.saving = true;
      const name = enrollment.name;
      let outcome = '';
      void updateFaceGallery((current) => {
        if (enrollmentRef.current !== enrollment) return null;
        if (current.length >= MAX_FACE_PROFILES) {
          outcome = 'Danh sách hồ sơ đã đầy.';
          return null;
        }
        const sameName = current.some((profile) => profile.name.toLocaleLowerCase('vi') === name.toLocaleLowerCase('vi'));
        if (sameName) {
          outcome = 'Tên này đã có trong danh sách. Hãy chọn tên khác.';
          return null;
        }
        const matched = enrollment.vectors.map((sample) => matchFace(sample, current)?.id);
        if (matched.some((id, index) => id !== undefined && matched.indexOf(id) !== index)) {
          outcome = 'Khuôn mặt này đã có hồ sơ.';
          return null;
        }
        outcome = `Đã đăng ký ${name}.`;
        return [...current, { id: crypto.randomUUID(), name, vectors: enrollment.vectors }];
      }).then(() => {
        if (enrollmentRef.current === enrollment) cancelEnrollment(outcome);
      }).catch(() => {
        if (enrollmentRef.current === enrollment) cancelEnrollment('Không lưu được hồ sơ trong trình duyệt này.');
      });
    }

    function offerFrame(mediaTime: number, now: number) {
      const connection = channel;
      if (!connection?.ready || !video || !context || video.paused || video.seeking
        || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight
        || !Number.isFinite(mediaTime) || mediaTime === lastMediaTime) return;
      if (lastMediaTime !== null && mediaTime < lastMediaTime - 0.2) {
        if (connection.job) connection.job.discard = true;
        identities.clear();
        latestScan.current = null;
        clearBody();
        publishLive();
        drawFaces(faceOverlayRef.current, null);
        if (enrollmentRef.current) enrollmentRef.current.vectors = [];
      }
      lastMediaTime = mediaTime;
      lastVideoFrameAt = now;
      const enrollment = enrollmentRef.current;
      if (connection.job || now - connection.sentAt < (enrollment ? ENROLL_INTERVAL_MS : SCAN_INTERVAL_MS)) return;

      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      const job: FrameJob = { id: ++connection.sequence, captureTime: now, width, height, enrollment, discard: false };
      connection.sentAt = now;
      connection.job = job;
      try {
        if (capture.width !== width) capture.width = width;
        if (capture.height !== height) capture.height = height;
        context.drawImage(video, 0, 0, width, height);
        createImageBitmap(capture).then((bitmap) => {
          if (disposed || channel !== connection || job.discard) {
            bitmap.close();
            if (connection.job === job) connection.job = null;
            return;
          }
          try {
            connection.worker.postMessage({ type: 'frame', id: job.id, bitmap } satisfies FaceWorkerRequest, [bitmap]);
            connection.timer = setTimeout(fail, 8_000);
          } catch {
            bitmap.close();
            fail();
          }
        }).catch(fail);
      } catch {
        fail();
      }
    }

    const hasVideoCallback = typeof video.requestVideoFrameCallback === 'function';
    function onVideoFrame(now: number, metadata: VideoFrameCallbackMetadata) {
      if (!video || disposed) return;
      frameCallback = video.requestVideoFrameCallback(onVideoFrame);
      offerFrame(metadata.mediaTime, now);
    }
    if (hasVideoCallback) frameCallback = video.requestVideoFrameCallback(onVideoFrame);
    const scanWatchdog = window.setInterval(() => {
      const now = performance.now();
      if (!hasVideoCallback) offerFrame(video.currentTime, now);
      const scan = latestScan.current;
      if (scan && now - scan.captureTime > FACE_MATCH_MAX_AGE_MS) {
        latestScan.current = null;
        identities.clear();
        drawFaces(faceOverlayRef.current, null);
        publishLive();
        setScanStatus('waiting');
      }
      if (lastVideoFrameAt && now - lastVideoFrameAt > FACE_MATCH_MAX_AGE_MS && enrollmentRef.current) {
        setNotice('Đang chờ camera gửi khung hình mới.');
      }
    }, 250);

    queueMicrotask(() => {
      if (disposed) return;
      setModelStatus('loading');
      try {
        if (!context || typeof createImageBitmap !== 'function' || typeof crypto.subtle === 'undefined') {
          throw new Error('Trình duyệt thiếu API xử lý khuôn mặt.');
        }
        const worker = new Worker(new URL('./desktop-face-worker.ts', import.meta.url), {
          type: 'module', name: 'visionai-face',
        });
        const connection: Channel = {
          worker, ready: false, sentAt: -Infinity, sequence: 0, job: null, timer: setTimeout(fail, 90_000),
        };
        channel = connection;
        channelRef.current = connection;
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<FaceWorkerResponse>) => {
          if (channelRef.current !== connection) return;
          if (data.type === 'error') {
            fail();
            return;
          }
          if (data.type === 'ready') {
            clearTimeout(connection.timer);
            connection.ready = true;
            setModelStatus('ready');
            return;
          }
          const job = connection.job;
          if (!job || data.id !== job.id) return;
          clearTimeout(connection.timer);
          connection.job = null;
          if (job.discard || performance.now() - job.captureTime > FACE_MATCH_MAX_AGE_MS) return;
          if (job.enrollment) registerSample(job.enrollment, data.scan);
          const faces = identities.observe(data.scan, faceGallerySnapshot(), job.captureTime);
          if (!faces) return;
          latestScan.current = { captureTime: job.captureTime, faces, width: job.width, height: job.height };
          setScanStatus(!data.scan.faceCount ? 'none' : data.scan.faces.some((face) => face.vector) ? 'visible' : 'distant');
          drawFaces(faceOverlayRef.current, latestScan.current);
          publishLive();
        };
        worker.postMessage({ type: 'init' } satisfies FaceWorkerRequest);
      } catch {
        fail();
      }
    });

    return () => {
      disposed = true;
      if (frameCallback !== null) video.cancelVideoFrameCallback(frameCallback);
      window.clearInterval(scanWatchdog);
      discardWorker();
      if (enrollmentRef.current) clearTimeout(enrollmentRef.current.timer);
      enrollmentRef.current = null;
    };
  }, [enabled, running, videoRef, cancelEnrollment, clearLive, clearBody, identities, publishLive, workerAttempt]);

  function changeEnabled(checked: boolean) {
    if (checked && enabled && modelStatus === 'error') {
      setNotice('');
      setWorkerAttempt((attempt) => attempt + 1);
    }
    if (!checked) {
      if (channelRef.current) channelRef.current.ready = false;
      clearLive();
      cancelEnrollment();
    }
    setEnabled(checked);
  }

  function enroll(input: string) {
    if (!channelRef.current?.ready || enrollmentRef.current) return;
    const name = cleanFaceName(input);
    if (!name || name.length > FACE_NAME_LIMIT) return;
    const timer = setTimeout(() => cancelEnrollment('Quét hết thời gian. Đưa mặt lại gần và thử lại.'), 28_000);
    enrollmentRef.current = { name, vectors: [], saving: false, timer };
    setEnrolling(true);
    setNotice('Nhìn vào camera. Chỉ để một người trong khung hình.');
  }

  function remove(id: string) {
    void updateFaceGallery((current) => current.filter((profile) => profile.id !== id))
      .then(() => {
        drawFaces(faceOverlayRef.current, latestScan.current);
        setNotice('Đã xóa hồ sơ khuôn mặt.');
      })
      .catch(() => setNotice('Không xóa được hồ sơ trong trình duyệt này.'));
  }

  function updateBody(
    frameWidth: number,
    frameHeight: number,
    captureTime: number,
    people: readonly Detection[],
    overlay: Detection[],
    decision: DecisionState,
    phones: readonly PhoneObservation[],
    knives: readonly KnifeObservation[],
    intrusionTrackIds: readonly number[],
  ) {
    if (!channelRef.current?.ready) return;
    const trialByTrack = new Map(overlay.flatMap((person) => person.trackId === undefined
      ? [] : [[person.trackId, person.label] as const]));
    bodyFrame.current = {
      captureTime,
      people: people.flatMap((person) => person.trackId === undefined ? [] : [{
        trackId: person.trackId,
        x1: person.x1 / frameWidth, x2: person.x2 / frameWidth,
        y1: person.y1 / frameHeight, y2: person.y2 / frameHeight,
        behavior: currentFaceBehavior(person, trialByTrack.get(person.trackId) ?? person.label, decision, phones, knives, intrusionTrackIds),
      }]),
    };
    publishLive();
  }

  return {
    enabled, changeEnabled, modelStatus, live, profiles, enrolling, notice, scanStatus, faceOverlayRef,
    enroll, remove, cancelEnrollment, clearLive, clearBody, updateBody,
  };
}
