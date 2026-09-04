import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { FEEDBACK_REASONS, type FeedbackReason, type FeedbackVerdict } from '../ai-review/types.ts';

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

let database: Database.Database | null | undefined;
let warned = false;

function warnUnavailable(error: unknown) {
  if (warned) return;
  warned = true;
  console.warn('[alert-history] SQLite store unavailable; continuing with an empty store.', {
    error: error instanceof Error ? error.message : String(error),
  });
}

function getDatabase() {
  if (database !== undefined) return database;
  try {
    const filename = process.env.VISIONAI_ALERT_HISTORY_DB || path.join(process.cwd(), 'data', 'alert-history.db');
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    database = new Database(filename);
    database.pragma('journal_mode = WAL');
    database.exec(`
      CREATE TABLE IF NOT EXISTS alerts (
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
      );
      CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts(created_at DESC);
    `);
  } catch (error) {
    database = null;
    warnUnavailable(error);
  }
  return database;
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

export function insertAlert(input: AlertHistoryInput): AlertHistoryRecord | null {
  const db = getDatabase();
  if (!db) return null;
  const alert: AlertHistoryRecord = { ...input, createdAt: input.createdAt || new Date().toISOString() };
  try {
    return db.transaction(() => {
      db.prepare(`INSERT OR REPLACE INTO alerts
        (id, label, level, time, occurred_at, camera_id, image, feedback_verdict, feedback_reasons, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        alert.id,
        alert.label,
        alert.level,
        alert.time,
        alert.occurredAt,
        alert.cameraId,
        alert.image || null,
        alert.feedback?.verdict || null,
        JSON.stringify(alert.feedback?.reasons || []),
        alert.createdAt,
      );
      db.prepare(`UPDATE alerts SET image = NULL WHERE id IN (
        SELECT id FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
      )`).run(ALERT_HISTORY_IMAGE_LIMIT);
      db.prepare(`DELETE FROM alerts WHERE id IN (
        SELECT id FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
      )`).run(ALERT_HISTORY_LIMIT);
      const stored = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alert.id) as AlertRow | undefined;
      return stored ? mapAlert(stored) : null;
    })();
  } catch (error) {
    warnUnavailable(error);
    return null;
  }
}

export function listAlerts(limit = ALERT_HISTORY_LIMIT): AlertHistoryRecord[] {
  const db = getDatabase();
  if (!db) return [];
  try {
    const rows = db.prepare('SELECT * FROM alerts ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(Math.min(Math.max(limit, 1), ALERT_HISTORY_LIMIT)) as AlertRow[];
    return rows.map(mapAlert);
  } catch (error) {
    warnUnavailable(error);
    return [];
  }
}

export function updateAlertFeedback(
  id: string,
  verdict: FeedbackVerdict,
  reasons: readonly FeedbackReason[],
): AlertHistoryRecord | null {
  const db = getDatabase();
  if (!db) return null;
  try {
    const result = db.prepare('UPDATE alerts SET feedback_verdict = ?, feedback_reasons = ? WHERE id = ?')
      .run(verdict, JSON.stringify([...new Set(reasons)]), id);
    if (!result.changes) return null;
    return mapAlert(db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow);
  } catch (error) {
    warnUnavailable(error);
    return null;
  }
}

export function clearAlerts(): boolean {
  const db = getDatabase();
  if (!db) return false;
  try {
    db.prepare('DELETE FROM alerts').run();
    return true;
  } catch (error) {
    warnUnavailable(error);
    return false;
  }
}

/** Test-only lifecycle hook; production code keeps one lazy process-level connection. */
export function closeAlertHistoryStoreForTests() {
  database?.close();
  database = undefined;
  warned = false;
}
