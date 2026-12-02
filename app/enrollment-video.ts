'use client';

/**
 * Enrolment from about ten seconds of the live camera: the person stands alone,
 * looks at the camera and turns around once. Every ~0.4 s the clearest face of
 * the frame (face worker) and the one tracked person's whole box (re-ID worker)
 * are embedded. Outliers are dropped and the most different samples kept, so the
 * back and the side count as much as the many near-identical front views.
 * Nothing but embeddings leaves this function.
 */

import type { FaceIdentityClient } from './face-client.ts';
import type { VideoCapture } from './known-people-panel.tsx';
import { cosine, meanEmbedding, selectDiverse } from '../lib/ai/reid-pipeline.ts';

type PersonBox = Readonly<{ trackId?: number; x1: number; y1: number; x2: number; y2: number }>;
type LatestPeople = Readonly<{ captureTime: number; frameWidth: number; frameHeight: number; people: readonly PersonBox[] }> | null;

export const ENROLL_VIDEO_MS = 10_000;
const STEP_MS = 400;
export const ENROLL_FACE_SAMPLES = 12;
export const ENROLL_BODY_SAMPLES = 16;
/** A face sample this unlike the others is someone else (or a bad crop). */
const FACE_OUTLIER = 0.35;
const BODY_OUTLIER = 0.5;

/** Keep samples that agree with the group, then the most different of those. */
export function curateSamples(samples: readonly Float32Array[], outlierBelow: number, keep: number): number[][] {
  const mean = meanEmbedding(samples);
  if (!mean) return [];
  const agreeing = samples.filter((sample) => cosine(sample, mean) >= outlierBelow);
  return selectDiverse(agreeing, keep, (sample) => sample).map((sample) => Array.from(sample, (v) => Math.round(v * 1e4) / 1e4));
}

export async function captureEnrollmentVideo(input: {
  video: HTMLVideoElement;
  client: FaceIdentityClient;
  latestPeople: () => LatestPeople;
  now: () => number;
  onProgress: (text: string) => void;
  durationMs?: number;
}): Promise<VideoCapture> {
  const { video, client, latestPeople, now, onProgress } = input;
  const end = now() + (input.durationMs ?? ENROLL_VIDEO_MS);
  const faces: Float32Array[] = [];
  const bodies: Float32Array[] = [];
  let steps = 0;
  let crowded = 0;
  let bodyUnavailable = false;
  onProgress('Đang tải model… Đứng một mình trước camera.');
  while (now() < end) {
    const started = now();
    steps += 1;
    const left = Math.max(0, Math.ceil((end - started) / 1000));
    onProgress(`Đang quay, còn ${left} giây. Nhìn vào camera rồi xoay người một vòng · ${faces.length} mẫu mặt, ${bodies.length} mẫu dáng người`);
    const latest = latestPeople();
    const tracked = latest && started - latest.captureTime < 1_500 ? latest.people.filter((p) => typeof p.trackId === 'number') : [];
    if (tracked.length > 1) {
      crowded += 1;
    } else if (video.videoWidth && video.videoHeight) {
      try {
        const face = await client.enroll(await createImageBitmap(video));
        if (face.embedding) faces.push(face.embedding);
        if (tracked.length === 1 && latest && !bodyUnavailable) {
          const scale = video.videoWidth / latest.frameWidth;
          const p = tracked[0];
          const x = Math.max(0, p.x1 * scale), y = Math.max(0, p.y1 * scale);
          const region = { x, y, width: Math.min(video.videoWidth, p.x2 * scale) - x, height: Math.min(video.videoHeight, p.y2 * scale) - y };
          const out = await client.body.embed(await createImageBitmap(video), [region]);
          if (out === null) bodyUnavailable = true;
          else if (out[0]) bodies.push(out[0]);
        }
      } catch {
        // a frame the browser could not snapshot: next step
      }
    }
    const wait = STEP_MS - (now() - started);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const embeddings = curateSamples(faces, FACE_OUTLIER, ENROLL_FACE_SAMPLES);
  const bodyEmbeddings = curateSamples(bodies, BODY_OUTLIER, ENROLL_BODY_SAMPLES);
  let reason: string | null = null;
  if (crowded > steps / 2) reason = 'Có nhiều người trong khung hình. Chỉ để một người rồi quay lại.';
  else if (!embeddings.length) {
    reason = `Không thấy rõ khuôn mặt (đã lấy ${bodyEmbeddings.length} mẫu dáng người). Đứng gần camera hơn, nhìn thẳng, đủ sáng rồi quay lại.`;
  } else if (bodyUnavailable) {
    reason = `Đã lấy ${embeddings.length} mẫu khuôn mặt; model dáng người chưa chạy được trên máy này (${client.body.error ?? 'lỗi'}). Bấm Lưu.`;
  } else if (!bodyEmbeddings.length) {
    reason = `Đã lấy ${embeddings.length} mẫu khuôn mặt nhưng chưa thấy cả người. Lùi ra để camera thấy từ đầu tới chân rồi quay lại, hoặc bấm Lưu.`;
  }
  return { embeddings, bodyEmbeddings, reason };
}
