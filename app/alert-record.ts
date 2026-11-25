/**
 * The alert record shared between the dashboard and the panels that render it.
 *
 * Moved out of app/page.tsx unchanged. It lived there because everything did;
 * the history list and the evidence lightbox cannot be separate components while
 * the type they both take is private to the file they are being lifted out of.
 */

import type { FeedbackReason, FeedbackVerdict } from '../lib/ai-review/types';

export type AlertLevel = 'warning' | 'danger';

/** Everything needed to re-examine a decision, captured from the frame that
 * caused it.
 *
 * The previous code read `overlayDetectionsRef.current` inside
 * `captureEvidenceImage()`, but that ref was only assigned *after* every
 * `saveAlert()` call in the cycle — so the saved thumbnail always carried the
 * boxes from the previous frame, and the one frame a reviewer would want to
 * check was the one frame never shown. */
export type EventEvidence = Readonly<{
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

export type AlertRecord = {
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
  notification?: { sent: boolean; error: string | null; queued?: boolean };
  /** Present when the seconds before this alert were captured. The bytes stay in
   * this tab; the server is told only that a clip exists and how long it is. */
  clip?: { startMs: number; endMs: number; byteLength: number };
};
