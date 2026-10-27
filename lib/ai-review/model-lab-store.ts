/**
 * Where training jobs and model candidates are recorded.
 *
 * Same adapter and the same failure posture as the candidate store beside it:
 * Turso and any Vercel deployment rethrow, a missing local development database
 * degrades to empty. This is a side channel, and a side channel may not take
 * camera monitoring down with it — a training run that cannot be recorded is a
 * lost record, not a lost camera.
 *
 * The store persists decisions and never artifacts. Weights live wherever the
 * training runner put them; these tables hold a path, a size and a SHA-256, so
 * the database stays small and nothing here can be mistaken for a model
 * registry the runtime loads from. `registerCandidate` has already refused any
 * path inside `public/models/` before a row gets here.
 */

import path from 'node:path';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';
import {
  CANDIDATE_STATUSES,
  JOB_STATUSES,
  type CandidateStatus,
  type JobStatus,
  type ModelCandidate,
  type TrainingJob,
} from './candidate-registry.ts';

const DEFAULT_JOB_LIMIT = 200;
const DEFAULT_CANDIDATE_LIMIT = 200;

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;
let warned = false;

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[model-lab] Local SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

export async function migrateModelLab(db: DatabaseAdapter): Promise<void> {
  await db.batch([
    {
      sql: `CREATE TABLE IF NOT EXISTS ai_training_jobs (
        id TEXT PRIMARY KEY,
        model_key TEXT NOT NULL,
        model_family TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        dataset_content_hash TEXT NOT NULL,
        hyperparameters TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        hardware TEXT NOT NULL DEFAULT '',
        source_commit TEXT NOT NULL,
        environment TEXT NOT NULL DEFAULT '{}',
        failure_reason TEXT
      )`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS ai_model_candidates (
        candidate_id TEXT PRIMARY KEY,
        model_key TEXT NOT NULL,
        production_version TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        training_job_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'trained'
          CHECK (status IN ('trained','benchmark_failed','benchmark_passed','shadow','approved','rejected','promoted')),
        artifact_path TEXT NOT NULL,
        artifact_sha256 TEXT NOT NULL,
        artifact_bytes INTEGER NOT NULL,
        metrics TEXT,
        approved_by TEXT,
        approved_at TEXT,
        notes TEXT
      )`,
    },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_training_jobs_created ON ai_training_jobs(created_at DESC)' },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_candidates_created ON ai_model_candidates(created_at DESC)' },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_candidates_status ON ai_model_candidates(status)' },
  ]);
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_MODEL_LAB_DB || path.join(process.cwd(), 'data', 'model-lab.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateModelLab(database);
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
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

function safeJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

type JobRow = {
  id: string; model_key: string; model_family: string; dataset_version: string;
  dataset_content_hash: string; hyperparameters: string; status: string; created_at: string;
  started_at: string | null; finished_at: string | null; hardware: string;
  source_commit: string; environment: string; failure_reason: string | null;
};

type CandidateRow = {
  candidate_id: string; model_key: string; production_version: string; dataset_version: string;
  training_job_id: string; created_at: string; status: string; artifact_path: string;
  artifact_sha256: string; artifact_bytes: number; metrics: string | null;
  approved_by: string | null; approved_at: string | null; notes: string | null;
};

function mapJob(row: JobRow): TrainingJob {
  return {
    id: row.id,
    modelKey: row.model_key,
    modelFamily: row.model_family,
    datasetVersion: row.dataset_version,
    datasetContentHash: row.dataset_content_hash,
    hyperparameters: safeJson(row.hyperparameters, {
      seed: 0, epochs: 0, batchSize: 0, imageSize: 0, learningRate: 0, optimizer: 'unknown', baseWeights: null,
    } as TrainingJob['hyperparameters']),
    status: (JOB_STATUSES as readonly string[]).includes(row.status) ? row.status as JobStatus : 'failed',
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    hardware: row.hardware,
    sourceCommit: row.source_commit,
    environment: safeJson(row.environment, {} as Record<string, string>),
    failureReason: row.failure_reason,
  };
}

function mapCandidate(row: CandidateRow): ModelCandidate {
  const status = (CANDIDATE_STATUSES as readonly string[]).includes(row.status)
    ? row.status as CandidateStatus
    : 'trained';
  return {
    candidateId: row.candidate_id,
    modelKey: row.model_key,
    productionVersion: row.production_version,
    datasetVersion: row.dataset_version,
    trainingJobId: row.training_job_id,
    createdAt: row.created_at,
    status,
    artifact: { path: row.artifact_path, sha256: row.artifact_sha256, bytes: row.artifact_bytes },
    metrics: row.metrics ? safeJson<unknown>(row.metrics, null) : null,
    // Only reported once actually approved, so a stale column cannot make an
    // unapproved candidate look signed off.
    approvedBy: status === 'approved' || status === 'promoted' ? row.approved_by : null,
    approvedAt: status === 'approved' || status === 'promoted' ? row.approved_at : null,
    notes: row.notes,
  };
}

export async function saveTrainingJob(job: TrainingJob): Promise<TrainingJob | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    await db.execute({
      sql: `INSERT OR REPLACE INTO ai_training_jobs
        (id, model_key, model_family, dataset_version, dataset_content_hash, hyperparameters,
         status, created_at, started_at, finished_at, hardware, source_commit, environment, failure_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        job.id, job.modelKey, job.modelFamily, job.datasetVersion, job.datasetContentHash,
        JSON.stringify(job.hyperparameters), job.status, job.createdAt, job.startedAt,
        job.finishedAt, job.hardware, job.sourceCommit, JSON.stringify(job.environment), job.failureReason,
      ],
    });
    return job;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export async function listTrainingJobs(limit = DEFAULT_JOB_LIMIT): Promise<TrainingJob[]> {
  const db = await getDatabase();
  if (!db) return [];
  try {
    const rows = (await db.execute({
      sql: 'SELECT * FROM ai_training_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?',
      args: [Math.min(Math.max(limit, 1), DEFAULT_JOB_LIMIT)],
    })).rows as JobRow[];
    return rows.map(mapJob);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
}

/** How many jobs are occupying the hardware right now. Used by the auto-train
 * trigger, which refuses to start a second one. */
export async function countActiveJobs(): Promise<number> {
  const db = await getDatabase();
  if (!db) return 0;
  try {
    const rows = (await db.execute({
      sql: "SELECT COUNT(*) AS total FROM ai_training_jobs WHERE status IN ('queued', 'running')",
    })).rows as Array<{ total: number }>;
    return Number(rows[0]?.total ?? 0);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return 0;
  }
}

export async function saveCandidate(candidate: ModelCandidate): Promise<ModelCandidate | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    await db.execute({
      sql: `INSERT OR REPLACE INTO ai_model_candidates
        (candidate_id, model_key, production_version, dataset_version, training_job_id, created_at,
         status, artifact_path, artifact_sha256, artifact_bytes, metrics, approved_by, approved_at, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        candidate.candidateId, candidate.modelKey, candidate.productionVersion, candidate.datasetVersion,
        candidate.trainingJobId, candidate.createdAt, candidate.status, candidate.artifact.path,
        candidate.artifact.sha256, candidate.artifact.bytes,
        candidate.metrics === null ? null : JSON.stringify(candidate.metrics),
        candidate.approvedBy, candidate.approvedAt, candidate.notes,
      ],
    });
    return candidate;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export async function listCandidateModels(limit = DEFAULT_CANDIDATE_LIMIT): Promise<ModelCandidate[]> {
  const db = await getDatabase();
  if (!db) return [];
  try {
    const rows = (await db.execute({
      sql: 'SELECT * FROM ai_model_candidates ORDER BY created_at DESC, rowid DESC LIMIT ?',
      args: [Math.min(Math.max(limit, 1), DEFAULT_CANDIDATE_LIMIT)],
    })).rows as CandidateRow[];
    return rows.map(mapCandidate);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
}

/** Commit a reviewed transition only while the row still has the status that
 * was reviewed. A concurrent rejection must never be overwritten by approval. */
export async function transitionCandidate(
  candidate: ModelCandidate,
  expectedStatus: CandidateStatus,
): Promise<{ candidate: ModelCandidate | null; conflict: boolean }> {
  const db = await getDatabase();
  if (!db) return { candidate: null, conflict: false };
  try {
    const result = await db.execute({
      sql: `UPDATE ai_model_candidates SET status = ?, metrics = ?, approved_by = ?, approved_at = ?, notes = ?
        WHERE candidate_id = ? AND status = ?`,
      args: [candidate.status, candidate.metrics === null ? null : JSON.stringify(candidate.metrics),
        candidate.approvedBy, candidate.approvedAt, candidate.notes, candidate.candidateId, expectedStatus],
    });
    return result.rowsAffected > 0
      ? { candidate, conflict: false }
      : { candidate: null, conflict: true };
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return { candidate: null, conflict: false };
  }
}

export async function getCandidateModel(candidateId: string): Promise<ModelCandidate | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    const row = (await db.execute({
      sql: 'SELECT * FROM ai_model_candidates WHERE candidate_id = ?',
      args: [candidateId],
    })).rows[0] as CandidateRow | undefined;
    return row ? mapCandidate(row) : null;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export function closeModelLabStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
  warned = false;
}
