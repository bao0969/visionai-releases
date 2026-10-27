import path from 'node:path';
import { FEEDBACK_REASONS, type FeedbackReason, type FeedbackVerdict } from '../ai-review/types.ts';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';

export const ALERT_HISTORY_LIMIT = 50;
export const ALERT_HISTORY_IMAGE_LIMIT = 12;

export type AlertHistoryRecord = {
  id: string;
  label: string;
  level: 'warning' | 'danger';
  time: string;
  occurredAt: string;
  cameraId: string;
  image?: string;
  feedback?: { verdict: FeedbackVerdict; reasons: FeedbackReason[] };
  createdAt: string;
};

export type AlertHistoryInput = Omit<AlertHistoryRecord, 'createdAt' | 'feedback'> & {
  createdAt?: string;
  feedback?: AlertHistoryRecord['feedback'];
};

type AlertRow = {
  id: string;
  label: string;
  level: 'warning' | 'danger';
  time: string;
  occurred_at: string;
  camera_id: string;
  image: string | null;
  feedback_verdict: FeedbackVerdict | null;
  feedback_reasons: string;
  created_at: string;
};

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;
let warned = false;

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[alert-history] Local SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

/** Exported so `scripts/doctor-turso.ts` can run the real migration against a
 * real Turso database rather than a copy of it that drifts. */
export async function migrateAlertHistory(database: DatabaseAdapter): Promise<void> {
  await database.batch([
    { sql: `CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('warning', 'danger')),
      time TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      camera_id TEXT NOT NULL,
      image TEXT,
      feedback_verdict TEXT,
      feedback_reasons TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts(created_at DESC)' },
  ]);
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_ALERT_HISTORY_DB || path.join(process.cwd(), 'data', 'alert-history.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateAlertHistory(database);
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
  // A rejected attempt must not stay cached. The store only rethrows when there
  // is no safe fallback (Turso, or any deployment on Vercel), and a serverless
  // instance that cached the rejection would answer every later request from one
  // transient outage until the platform recycled it.
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

function safeReasons(value: string): FeedbackReason[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((reason: unknown): reason is FeedbackReason => (
        typeof reason === 'string' && FEEDBACK_REASONS.includes(reason as FeedbackReason)
      ))
      : [];
  } catch {
    return [];
  }
}

function mapAlert(row: AlertRow): AlertHistoryRecord {
  const feedback = row.feedback_verdict
    ? { verdict: row.feedback_verdict, reasons: safeReasons(row.feedback_reasons) }
    : undefined;
  return {
    id: row.id,
    label: row.label,
    level: row.level,
    time: row.time,
    occurredAt: row.occurred_at,
    cameraId: row.camera_id,
    image: row.image || undefined,
    feedback,
    createdAt: row.created_at,
  };
}

export async function insertAlert(input: AlertHistoryInput): Promise<AlertHistoryRecord | null> {
  const db = await getDatabase();
  if (!db) return null;
  const alert: AlertHistoryRecord = { ...input, createdAt: input.createdAt || new Date().toISOString() };
  try {
    // A retried delivery of the same alert is an upsert, not a replace: REPLACE
    // deletes the row first, which would erase the operator's feedback and move
    // the alert to the top of the history with a new created_at.
    const results = await db.batch([
      {
        sql: `INSERT INTO alerts
          (id, label, level, time, occurred_at, camera_id, image, feedback_verdict, feedback_reasons, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            label = excluded.label,
            level = excluded.level,
            time = excluded.time,
            occurred_at = excluded.occurred_at,
            camera_id = excluded.camera_id,
            image = COALESCE(excluded.image, alerts.image),
            feedback_reasons = CASE WHEN excluded.feedback_verdict IS NULL
              THEN alerts.feedback_reasons ELSE excluded.feedback_reasons END,
            feedback_verdict = COALESCE(excluded.feedback_verdict, alerts.feedback_verdict)`,
        args: [alert.id, alert.label, alert.level, alert.time, alert.occurredAt, alert.cameraId,
          alert.image || null, alert.feedback?.verdict || null,
          JSON.stringify(alert.feedback?.reasons || []), alert.createdAt],
      },
      {
        sql: `UPDATE alerts SET image = NULL WHERE id IN (
          SELECT id FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )`,
        args: [ALERT_HISTORY_IMAGE_LIMIT],
      },
      {
        sql: `DELETE FROM alerts WHERE id IN (
          SELECT id FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
        )`,
        args: [ALERT_HISTORY_LIMIT],
      },
      { sql: 'SELECT * FROM alerts WHERE id = ?', args: [alert.id] },
    ]);
    const stored = results.at(-1)?.rows[0] as AlertRow | undefined;
    return stored ? mapAlert(stored) : null;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export async function listAlerts(limit = ALERT_HISTORY_LIMIT): Promise<AlertHistoryRecord[]> {
  const db = await getDatabase();
  if (!db) return [];
  try {
    const result = await db.execute({
      sql: 'SELECT * FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT ?',
      args: [Math.min(Math.max(limit, 1), ALERT_HISTORY_LIMIT)],
    });
    const rows = result.rows as AlertRow[];
    return rows.map(mapAlert);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return [];
  }
}

export async function updateAlertFeedback(
  id: string,
  verdict: FeedbackVerdict,
  reasons: readonly FeedbackReason[],
): Promise<AlertHistoryRecord | null> {
  const db = await getDatabase();
  if (!db) return null;
  try {
    const results = await db.batch([
      {
        sql: 'UPDATE alerts SET feedback_verdict = ?, feedback_reasons = ? WHERE id = ?',
        args: [verdict, JSON.stringify([...new Set(reasons)]), id],
      },
      { sql: 'SELECT * FROM alerts WHERE id = ?', args: [id] },
    ]);
    if (!results[0].rowsAffected) return null;
    return mapAlert(results[1].rows[0] as AlertRow);
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return null;
  }
}

export async function clearAlerts(): Promise<boolean> {
  const db = await getDatabase();
  if (!db) return false;
  try {
    await db.execute({ sql: 'DELETE FROM alerts' });
    return true;
  } catch (error) {
    if (db.kind === 'turso') throw error;
    warnUnavailable(error);
    return false;
  }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export function closeAlertHistoryStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
  warned = false;
}
