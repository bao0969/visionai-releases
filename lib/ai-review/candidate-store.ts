/**
 * Where candidate samples live.
 *
 * Built on the same adapter as the alert history and the video-event store, and
 * deliberately so: it inherits the behaviour those were fixed to have. Turso and
 * any Vercel deployment rethrow, because a serverless filesystem accepts writes
 * that vanish and a collector that silently loses everything is worse than one
 * that reports it. A local development database is allowed to be missing, and
 * the store then degrades to empty rather than taking the dashboard down with
 * it — this is a side channel, and a side channel may not be a single point of
 * failure for camera monitoring.
 *
 * Two ceilings, for the two different things that grow. Rows are metadata and
 * cheap; thumbnails are inline base64 JPEG and are what actually fills a hosted
 * database. Thumbnails are dropped from older rows first, so the record of what
 * was collected outlives the pixels, exactly as the video-event store does.
 *
 * No raw video is ever written here. A clip stays on the device that recorded
 * it (lib/video-search/local-clip-store.ts) and this table holds its id and time
 * window, which is enough to fetch it later and not enough to become a bill.
 */

import path from 'node:path';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';
import {
  isCandidateReason,
  isReviewStatus,
  type CandidateReason,
  type CandidateSample,
  type ReviewStatus,
} from './candidate.ts';

const DEFAULT_CANDIDATE_LIMIT = 2_000;
const DEFAULT_CANDIDATE_THUMBNAIL_LIMIT = 200;
/** Base64 of a 480px JPEG at quality 0.72 runs well under this. Past it the row
 * itself is the risk: hosted databases cap row size, and one oversized thumbnail
 * can fail an insert that should have recorded a sample. */
const DEFAULT_THUMBNAIL_MAX_BYTES = 256 * 1024;

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;
let warned = false;

function positiveEnvironmentNumber(name: string, fallback: number) {
  const configured = process.env[name];
  if (!configured || !/^\d+$/.test(configured)) return fallback;
  const value = Number(configured);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function getCandidateLimit() {
  return positiveEnvironmentNumber('AI_REVIEW_CANDIDATE_LIMIT', DEFAULT_CANDIDATE_LIMIT);
}

export function getCandidateThumbnailLimit() {
  return Math.min(
    positiveEnvironmentNumber('AI_REVIEW_THUMBNAIL_LIMIT', DEFAULT_CANDIDATE_THUMBNAIL_LIMIT),
    getCandidateLimit(),
  );
}

export function getThumbnailMaxBytes() {
  return positiveEnvironmentNumber('AI_REVIEW_THUMBNAIL_MAX_BYTES', DEFAULT_THUMBNAIL_MAX_BYTES);
}

/** An oversized thumbnail is dropped, not the sample: the reasons, the
 * confidence and the provenance are the record; the image is evidence the store
 * cannot afford. */
export function thumbnailWithinLimit(thumbnail: string | undefined, maxBytes = getThumbnailMaxBytes()) {
  if (!thumbnail) return null;
  return Buffer.byteLength(thumbnail, 'utf8') <= maxBytes ? thumbnail : null;
}

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[ai-review] Local SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

type CandidateRow = {
  id: string;
  created_at: string;
  camera_id: string;
  source_type: string;
  captured_at: string;
  model: string;
  model_version: string;
  predicted_label: string;
  confidence: number;
  threshold: number;
  reasons: string;
  priority: number;
  dedup_key: string | null;
  thumbnail: string | null;
  clip_id: string | null;
  clip_start_ms: number | null;
  clip_end_ms: number | null;
  frame_width: number;
  frame_height: number;
  camera_quality: string | null;
  posture: string | null;
  track_id: number | null;
  review_status: string;
  review_corrected_label: string | null;
  review_reasons: string;
  review_note: string | null;
  reviewed_at: string | null;
  audio_included: number;
  anonymized: number;
};

/** Exported for the same reason as `migrateAlertHistory`: a deployment check
 * that runs its own copy of the schema proves nothing about the one production
 * uses. */
export async function migrateCandidateStore(db: DatabaseAdapter): Promise<void> {
  await db.batch([
    {
      sql: `CREATE TABLE IF NOT EXISTS ai_review_candidates (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        camera_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        model TEXT NOT NULL,
        model_version TEXT NOT NULL,
        predicted_label TEXT NOT NULL,
        confidence REAL NOT NULL,
        threshold REAL NOT NULL,
        reasons TEXT NOT NULL,
        priority REAL NOT NULL DEFAULT 0,
        dedup_key TEXT,
        thumbnail TEXT,
        clip_id TEXT,
        clip_start_ms INTEGER,
        clip_end_ms INTEGER,
        frame_width INTEGER NOT NULL DEFAULT 0,
        frame_height INTEGER NOT NULL DEFAULT 0,
        camera_quality TEXT,
        posture TEXT,
        track_id INTEGER,
        review_status TEXT NOT NULL DEFAULT 'pending'
          CHECK (review_status IN ('pending', 'accepted', 'rejected', 'ignored')),
        review_corrected_label TEXT,
        review_reasons TEXT NOT NULL DEFAULT '[]',
        review_note TEXT,
        reviewed_at TEXT,
        audio_included INTEGER NOT NULL DEFAULT 0,
        anonymized INTEGER NOT NULL DEFAULT 0
      )`,
    },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_ai_review_created_at ON ai_review_candidates(created_at DESC)' },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_ai_review_status ON ai_review_candidates(review_status)' },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_ai_review_camera ON ai_review_candidates(camera_id)' },
  ]);
  // Partial, so rows written before the column existed neither conflict with
  // each other nor block the index. Same construction as the video-event dedup
  // index, for the same cross-instance reason.
  await db.execute({
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_review_dedup_key
      ON ai_review_candidates(dedup_key) WHERE dedup_key IS NOT NULL`,
  });
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_AI_REVIEW_DB || path.join(process.cwd(), 'data', 'ai-review.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateCandidateStore(database);
      return database;
    } catch (error) {
      if (error instanceof DatabaseUnavailableError || database?.kind === 'turso' || process.env.VERCEL === '1') {
        database?.close();
        database = undefined;
        throw error;
      }
      database?.close();
      database = null;
      warnUnavailable(error);
      return null;
    }
  })();
  // A rejected attempt must not stay cached; one transient outage would
  // otherwise answer every later request until the platform recycled the
  // instance.
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

function safeReasons(value: string): CandidateReason[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isCandidateReason) : [];
  } catch {
    return [];
  }
}

function safeStrings(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapCandidate(row: CandidateRow): CandidateSample {
  const status: ReviewStatus = isReviewStatus(row.review_status) ? row.review_status : 'pending';
  const reviewReasons = safeStrings(row.review_reasons);
  return {
    id: row.id,
    createdAt: row.created_at,
    source: {
      cameraId: row.camera_id,
      sourceType: (['webcam', 'rtsp', 'imou', 'file'] as const).find((type) => type === row.source_type) ?? 'unknown',
      capturedAt: row.captured_at,
    },
    prediction: {
      model: row.model,
      modelVersion: row.model_version,
      label: row.predicted_label,
      confidence: row.confidence,
      threshold: row.threshold,
    },
    hardExampleReasons: safeReasons(row.reasons),
    priority: row.priority,
    evidence: {
      ...(row.thumbnail ? { thumbnail: row.thumbnail } : {}),
      ...(row.clip_id ? { clipId: row.clip_id } : {}),
      ...(row.clip_start_ms === null ? {} : { clipStartMs: row.clip_start_ms }),
      ...(row.clip_end_ms === null ? {} : { clipEndMs: row.clip_end_ms }),
    },
    environment: {
      frameWidth: row.frame_width,
      frameHeight: row.frame_height,
      ...(row.camera_quality ? { cameraQuality: row.camera_quality } : {}),
      ...(row.posture === 'normal' || row.posture === 'abnormal' || row.posture === 'unknown'
        ? { posture: row.posture }
        : {}),
      trackId: row.track_id,
    },
    review: {
      status,
      // Only ever reported for a rejection. A corrected label that survived on a
      // row whose status later changed must not read as a label on an accepted
      // sample.
      ...(status === 'rejected' && row.review_corrected_label ? { correctedLabel: row.review_corrected_label } : {}),
      ...(reviewReasons.length ? { reasons: reviewReasons } : {}),
      ...(row.review_note ? { note: row.review_note } : {}),
      ...(status !== 'pending' && row.reviewed_at ? { reviewedAt: row.reviewed_at } : {}),
    },
    privacy: {
      // Not read from the column. Nothing in this pipeline collects audio, so
      // the only honest value is false, and a corrupted row must not be able to
      // claim otherwise.
      audioIncluded: false,
      anonymized: row.anonymized === 1,
    },
  };
}

export type CandidateInsert = Omit<CandidateSample, 'review'> & Readonly<{ dedupKey?: string }>;

/** Write one candidate, or recognise that a peer already wrote it.
 *
 * Returns the stored row either way, so a client that lost a dedup race still
 * gets the sample it should display rather than an error it has to interpret. */
export async function insertCandidate(input: CandidateInsert): Promise<CandidateSample | null> {
  const db = await getDatabase();
  if (!db) return null;
  const thumbnail = thumbnailWithinLimit(input.evidence.thumbnail);
  const dedupKey = input.dedupKey?.trim() || null;
  try {
    const results = await db.batch([
      {
        sql: `INSERT INTO ai_review_candidates
          (id, created_at, camera_id, source_type, captured_at, model, model_version, predicted_label,
           confidence, threshold, reasons, priority, dedup_key, thumbnail, clip_id, clip_start_ms, clip_end_ms,
           frame_width, frame_height, camera_quality, posture, track_id,
           review_status, review_corrected_label, review_reasons, review_note, reviewed_at,
           audio_included, anonymized)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '[]', NULL, NULL, 0, ?)
          ON CONFLICT(dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING`,
        args: [
          input.id, input.createdAt, input.source.cameraId, input.source.sourceType, input.source.capturedAt,
          input.prediction.model, input.prediction.modelVersion, input.prediction.label,
          input.prediction.confidence, input.prediction.threshold,
          JSON.stringify([...input.hardExampleReasons]), input.priority, dedupKey, thumbnail,
          input.evidence.clipId ?? null, input.evidence.clipStartMs ?? null, input.evidence.clipEndMs ?? null,
          input.environment.frameWidth, input.environment.frameHeight,
          input.environment.cameraQuality ?? null, input.environment.posture ?? null,
          input.environment.trackId ?? null,
          input.privacy.anonymized ? 1 : 0,
        ],
      },
      {
        // Pixels go before rows: the record of what was collected is worth more
        // than the image, and the image is what costs.
        sql: `UPDATE ai_review_candidates SET thumbnail = NULL WHERE id IN (
          SELECT id FROM ai_review_candidates WHERE thumbnail IS NOT NULL
          ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )`,
        args: [getCandidateThumbnailLimit()],
      },
      {
        sql: `DELETE FROM ai_review_candidates WHERE id IN (
          SELECT id FROM ai_review_candidates
          ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )`,
        args: [getCandidateLimit()],
      },
      { sql: 'SELECT * FROM ai_review_candidates WHERE id = ?', args: [input.id] },
    ]);
    const stored = results.at(-1)?.rows[0] as CandidateRow | undefined;
    if (stored) return mapCandidate(stored);
    if (!dedupKey) return null;
    // Lost the race, or retention removed it in the same batch. Report the row
    // that does represent this moment if there is one.
    const winner = (await db.execute({
      sql: 'SELECT * FROM ai_review_candidates WHERE dedup_key = ?',
      args: [dedupKey],
    })).rows[0] as CandidateRow | undefined;
    return winner ? mapCandidate(winner) : null;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export type CandidateFilters = Readonly<{
  status?: ReviewStatus;
  cameraId?: string;
  limit?: number;
  /** Highest-priority first instead of newest first, for a reviewer working
   * through a backlog. */
  orderBy?: 'created_at' | 'priority';
}>;

export async function listCandidates(filters: CandidateFilters = {}): Promise<CandidateSample[]> {
  const db = await getDatabase();
  if (!db) return [];
  const clauses: string[] = [];
  const values: (string | number)[] = [];
  if (filters.status && isReviewStatus(filters.status)) { clauses.push('review_status = ?'); values.push(filters.status); }
  if (filters.cameraId) { clauses.push('camera_id = ?'); values.push(filters.cameraId); }
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const order = filters.orderBy === 'priority'
    ? 'priority DESC, created_at DESC, rowid DESC'
    : 'created_at DESC, rowid DESC';
  try {
    const rows = (await db.execute({
      sql: `SELECT * FROM ai_review_candidates ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
        ORDER BY ${order} LIMIT ?`,
      args: [...values, limit],
    })).rows as CandidateRow[];
    return rows.map(mapCandidate);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
}

/** A single database snapshot for dataset export. UI queries remain capped at
 * 200; an explicit export limit is reported as partial rather than hidden. */
export async function exportReviewedCandidates(limit?: number): Promise<{
  candidates: CandidateSample[]; total: number; complete: boolean;
}> {
  const db = await getDatabase();
  if (!db) throw new DatabaseUnavailableError('[dataset] Candidate store is unavailable.');
  const rows = (await db.execute({
    sql: "SELECT * FROM ai_review_candidates WHERE review_status IN ('accepted', 'rejected') ORDER BY created_at DESC, rowid DESC",
  })).rows as CandidateRow[];
  const selected = limit === undefined ? rows : rows.slice(0, limit);
  return { candidates: selected.map(mapCandidate), total: rows.length, complete: selected.length === rows.length };
}

export async function getCandidate(id: string): Promise<CandidateSample | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    const row = (await db.execute({
      sql: 'SELECT * FROM ai_review_candidates WHERE id = ?',
      args: [id],
    })).rows[0] as CandidateRow | undefined;
    return row ? mapCandidate(row) : null;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

/** Persist a human decision. The caller has already put it through `applyReview`
 * in ./candidate.ts, which is what enforces the rules; this only writes the
 * result and hands back what was stored. */
export async function saveCandidateReview(sample: CandidateSample): Promise<CandidateSample | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    const results = await db.batch([
      {
        sql: `UPDATE ai_review_candidates
          SET review_status = ?, review_corrected_label = ?, review_reasons = ?, review_note = ?, reviewed_at = ?
          WHERE id = ?`,
        args: [
          sample.review.status,
          sample.review.correctedLabel ?? null,
          JSON.stringify([...(sample.review.reasons ?? [])]),
          sample.review.note ?? null,
          sample.review.reviewedAt ?? null,
          sample.id,
        ],
      },
      { sql: 'SELECT * FROM ai_review_candidates WHERE id = ?', args: [sample.id] },
    ]);
    if (!results[0].rowsAffected) return null;
    const row = results[1].rows[0] as CandidateRow | undefined;
    return row ? mapCandidate(row) : null;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export type CandidateCounts = Readonly<Record<ReviewStatus, number>>;

export async function countCandidatesByStatus(): Promise<CandidateCounts> {
  const empty: CandidateCounts = { pending: 0, accepted: 0, rejected: 0, ignored: 0 };
  const db = await getDatabase();
  if (!db) return empty;
  try {
    const rows = (await db.execute({
      sql: 'SELECT review_status AS status, COUNT(*) AS total FROM ai_review_candidates GROUP BY review_status',
    })).rows as Array<{ status: string; total: number }>;
    const counts = { ...empty };
    for (const row of rows) {
      if (isReviewStatus(row.status)) counts[row.status] = Number(row.total) || 0;
    }
    return counts;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return empty;
  }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export function closeCandidateStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
  warned = false;
}
