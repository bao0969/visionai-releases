/**
 * Enrolled people for known-person recognition.
 *
 * Stores a name, the operator's consent record and up to MAX_EMBEDDINGS face
 * embeddings (128 float32 each, base64) per person. No face photograph is ever
 * stored: the browser computes embeddings and sends only those. Embeddings are
 * biometric personal data, so they are only returned to an authenticated
 * dashboard session, and deleting a person deletes every embedding with it.
 *
 * Optional body embeddings (OSNet re-ID, 512 float32) from an enrolment video
 * describe build and today's clothes. They are kept for BODY_RETENTION_MS only
 * and dropped on every read and write after that: they stop being useful once
 * the person changes clothes, and keeping them longer would only keep data.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';
import { addColumnIfMissing } from '../db/migrate.ts';

export const MAX_PEOPLE = 30;
export const MAX_EMBEDDINGS = 12;
/** AdaFace IR-101 (app/face-assets.ts). Samples of any other model are kept
 * only to tell the operator who needs to be scanned again. */
export const FACE_MODEL = 'adaface-ir101-webface12m';
export const LEGACY_FACE_MODEL = 'sface-2021dec';
export const EMBEDDING_DIMENSIONS = 512;
export const MAX_NAME_LENGTH = 60;
export const MAX_BODY_EMBEDDINGS = 24;
export const BODY_DIMENSIONS = 512;
/** Model the stored body embeddings came from; others are ignored and pruned. */
export const BODY_MODEL = 'osnet-ain-x1-0-msmt17';
export const BODY_RETENTION_MS = 24 * 60 * 60 * 1000;

export type StoredBodyEmbedding = { embedding: number[]; capturedAt: string };

export type KnownPersonRecord = {
  id: string;
  name: string;
  consentAt: string;
  consentNote: string;
  createdAt: string;
  embeddings: number[][];
  bodyEmbeddings: StoredBodyEmbedding[];
  /** Face samples of the earlier model (SFace): unusable now, the person must be scanned again. */
  legacySamples: number;
};

export class KnownPeopleError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'KnownPeopleError';
    this.status = status;
  }
}

let database: DatabaseAdapter | null | undefined;
let databasePromise: Promise<DatabaseAdapter | null> | undefined;

export async function migrateKnownPeople(db: DatabaseAdapter): Promise<void> {
  await db.batch([
    { sql: `CREATE TABLE IF NOT EXISTS known_people (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      consent_at TEXT NOT NULL,
      consent_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )` },
    { sql: `CREATE TABLE IF NOT EXISTS known_face_embeddings (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      embedding TEXT NOT NULL,
      created_at TEXT NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_known_face_person ON known_face_embeddings(person_id, created_at)' },
    { sql: `CREATE TABLE IF NOT EXISTS known_body_embeddings (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      model TEXT NOT NULL,
      embedding TEXT NOT NULL,
      captured_at TEXT NOT NULL
    )` },
    { sql: 'CREATE INDEX IF NOT EXISTS idx_known_body_person ON known_body_embeddings(person_id, captured_at)' },
  ]);
  // Rows written before 2026-12-02 are SFace (128-d).
  await addColumnIfMissing(db, 'known_face_embeddings', 'model', `TEXT NOT NULL DEFAULT '${LEGACY_FACE_MODEL}'`);
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_KNOWN_PEOPLE_DB || path.join(process.cwd(), 'data', 'known-people.db');
    try {
      database = createDatabaseAdapter({ localFilename: filename });
      await migrateKnownPeople(database);
      return database;
    } catch (error) {
      // No silent empty fallback for biometric data on a deployment: a store
      // that cannot start must say so, not pretend nobody is enrolled.
      database?.close();
      database = undefined;
      if (error instanceof DatabaseUnavailableError) throw error;
      throw new DatabaseUnavailableError('Không mở được kho người quen.', { cause: error });
    }
  })();
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

export function encodeEmbedding(values: readonly number[]): string {
  if (values.length !== EMBEDDING_DIMENSIONS || !values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new KnownPeopleError(`Mỗi vector khuôn mặt phải có ${EMBEDDING_DIMENSIONS} số hữu hạn.`);
  }
  const norm = Math.hypot(...values);
  if (!(norm > 0.5 && norm < 1.5)) throw new KnownPeopleError('Vector khuôn mặt phải được chuẩn hoá.');
  return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

function encodeVector(values: readonly number[], dimensions: number, label: string): string {
  if (values.length !== dimensions || !values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new KnownPeopleError(`Mỗi vector ${label} phải có ${dimensions} số hữu hạn.`);
  }
  const norm = Math.hypot(...values);
  if (!(norm > 0.5 && norm < 1.5)) throw new KnownPeopleError(`Vector ${label} phải được chuẩn hoá.`);
  return Buffer.from(new Float32Array(values).buffer).toString('base64');
}

export function encodeBodyEmbedding(values: readonly number[]): string {
  return encodeVector(values, BODY_DIMENSIONS, 'dáng người');
}

export function decodeBodyEmbedding(text: string): number[] {
  const bytes = Buffer.from(text, 'base64');
  if (bytes.byteLength !== BODY_DIMENSIONS * 4) throw new KnownPeopleError('Vector dáng người đã lưu bị hỏng.', 500);
  return Array.from(new Float32Array(new Uint8Array(bytes).buffer), (v) => Math.round(v * 1e6) / 1e6);
}

function pruneBodies(now = Date.now()) {
  return {
    sql: 'DELETE FROM known_body_embeddings WHERE captured_at < ? OR model <> ?',
    args: [new Date(now - BODY_RETENTION_MS).toISOString(), BODY_MODEL],
  };
}

function bodyInserts(personId: string, embeddings: readonly number[][], now: number) {
  return [
    ...embeddings.map((e, i) => ({
      sql: 'INSERT INTO known_body_embeddings (id, person_id, model, embedding, captured_at) VALUES (?, ?, ?, ?, ?)',
      args: [`${personId}-b-${randomUUID()}`, personId, BODY_MODEL, encodeBodyEmbedding(e), new Date(now + i).toISOString()],
    })),
    {
      sql: `DELETE FROM known_body_embeddings WHERE person_id = ? AND id IN (
        SELECT id FROM known_body_embeddings WHERE person_id = ? ORDER BY captured_at DESC LIMIT -1 OFFSET ?)`,
      args: [personId, personId, MAX_BODY_EMBEDDINGS],
    },
  ];
}

export function decodeEmbedding(text: string): number[] {
  // Only current-model rows are decoded (listKnownPeople skips the others).
  const bytes = Buffer.from(text, 'base64');
  if (bytes.byteLength !== EMBEDDING_DIMENSIONS * 4) throw new KnownPeopleError('Vector khuôn mặt đã lưu bị hỏng.', 500);
  const view = new Float32Array(new Uint8Array(bytes).buffer);
  return Array.from(view, (v) => Math.round(v * 1e6) / 1e6);
}

export function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? value.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) throw new KnownPeopleError(`Tên phải có 1-${MAX_NAME_LENGTH} ký tự.`);
  return name;
}

export async function listKnownPeople(): Promise<KnownPersonRecord[]> {
  const db = (await getDatabase())!;
  const [, people, embeddings, bodies] = await db.batch([
    pruneBodies(),
    { sql: 'SELECT * FROM known_people ORDER BY created_at ASC' },
    { sql: 'SELECT person_id, embedding, model FROM known_face_embeddings ORDER BY created_at ASC' },
    { sql: 'SELECT person_id, embedding, captured_at FROM known_body_embeddings ORDER BY captured_at ASC' },
  ]);
  const bodyByPerson = new Map<string, StoredBodyEmbedding[]>();
  for (const row of bodies.rows) {
    const list = bodyByPerson.get(String(row.person_id)) ?? [];
    list.push({ embedding: decodeBodyEmbedding(String(row.embedding)), capturedAt: String(row.captured_at) });
    bodyByPerson.set(String(row.person_id), list);
  }
  const byPerson = new Map<string, number[][]>();
  const legacy = new Map<string, number>();
  for (const row of embeddings.rows) {
    if (String(row.model) !== FACE_MODEL) {
      legacy.set(String(row.person_id), (legacy.get(String(row.person_id)) ?? 0) + 1);
      continue;
    }
    const list = byPerson.get(String(row.person_id)) ?? [];
    list.push(decodeEmbedding(String(row.embedding)));
    byPerson.set(String(row.person_id), list);
  }
  return people.rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    consentAt: String(row.consent_at),
    consentNote: String(row.consent_note ?? ''),
    createdAt: String(row.created_at),
    embeddings: byPerson.get(String(row.id)) ?? [],
    bodyEmbeddings: bodyByPerson.get(String(row.id)) ?? [],
    legacySamples: legacy.get(String(row.id)) ?? 0,
  }));
}

/** Enrol a person with their first face samples. Consent must be affirmed by
 * the operator for this person; it is recorded with its time. */
export async function createKnownPerson(input: {
  name: unknown; consent: unknown; consentNote?: unknown; embeddings: unknown; bodyEmbeddings?: unknown;
}): Promise<KnownPersonRecord> {
  if (input.consent !== true) {
    throw new KnownPeopleError('Cần xác nhận người này đã đồng ý cho lưu đặc trưng khuôn mặt.');
  }
  const name = cleanName(input.name);
  const embeddings = parseEmbeddings(input.embeddings, 1);
  const bodies = parseBodyEmbeddings(input.bodyEmbeddings);
  const note = typeof input.consentNote === 'string' ? input.consentNote.trim().slice(0, 200) : '';
  const db = (await getDatabase())!;
  const count = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM known_people' });
  if (Number(count.rows[0]?.n ?? 0) >= MAX_PEOPLE) throw new KnownPeopleError(`Tối đa ${MAX_PEOPLE} người quen.`, 409);
  const id = `kp-${randomUUID()}`;
  const now = new Date().toISOString();
  await db.batch([
    { sql: 'INSERT INTO known_people (id, name, consent_at, consent_note, created_at) VALUES (?, ?, ?, ?, ?)', args: [id, name, now, note, now] },
    ...embeddings.map((e, i) => ({
      sql: 'INSERT INTO known_face_embeddings (id, person_id, embedding, created_at, model) VALUES (?, ?, ?, ?, ?)',
      args: [`${id}-${randomUUID()}`, id, encodeEmbedding(e), new Date(Date.parse(now) + i).toISOString(), FACE_MODEL],
    })),
    ...bodyInserts(id, bodies, Date.parse(now)),
  ]);
  return { id, name, consentAt: now, consentNote: note, createdAt: now, embeddings, legacySamples: 0,
    bodyEmbeddings: bodies.map((embedding, i) => ({ embedding, capturedAt: new Date(Date.parse(now) + i).toISOString() })) };
}

/** Add face and/or body samples to an enrolled person (oldest dropped beyond
 * MAX_EMBEDDINGS / MAX_BODY_EMBEDDINGS). Returns the face sample count. */
export async function addEmbeddings(personId: string, raw: unknown, rawBodies?: unknown): Promise<number> {
  const embeddings = raw === undefined && rawBodies !== undefined ? [] : parseEmbeddings(raw, 1);
  const bodies = parseBodyEmbeddings(rawBodies);
  if (!embeddings.length && !bodies.length) throw new KnownPeopleError('Không có mẫu nào để thêm.');
  const db = (await getDatabase())!;
  const exists = await db.execute({ sql: 'SELECT id FROM known_people WHERE id = ?', args: [personId] });
  if (!exists.rows.length) throw new KnownPeopleError('Không tìm thấy người này.', 404);
  const now = Date.now();
  const results = await db.batch([
    ...embeddings.map((e, i) => ({
      sql: 'INSERT INTO known_face_embeddings (id, person_id, embedding, created_at, model) VALUES (?, ?, ?, ?, ?)',
      args: [`${personId}-${randomUUID()}`, personId, encodeEmbedding(e), new Date(now + i).toISOString(), FACE_MODEL],
    })),
    // New-model samples replace the old model's, which cannot be compared with them.
    ...(embeddings.length ? [{ sql: 'DELETE FROM known_face_embeddings WHERE person_id = ? AND model <> ?', args: [personId, FACE_MODEL] }] : []),
    {
      sql: `DELETE FROM known_face_embeddings WHERE person_id = ? AND model = ? AND id IN (
        SELECT id FROM known_face_embeddings WHERE person_id = ? AND model = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?)`,
      args: [personId, FACE_MODEL, personId, FACE_MODEL, MAX_EMBEDDINGS],
    },
    pruneBodies(now),
    ...bodyInserts(personId, bodies, now),
    { sql: 'SELECT COUNT(*) AS n FROM known_face_embeddings WHERE person_id = ? AND model = ?', args: [personId, FACE_MODEL] },
  ]);
  return Number(results.at(-1)?.rows[0]?.n ?? 0);
}

export async function renameKnownPerson(personId: string, rawName: unknown): Promise<boolean> {
  const name = cleanName(rawName);
  const db = (await getDatabase())!;
  const result = await db.execute({ sql: 'UPDATE known_people SET name = ? WHERE id = ?', args: [name, personId] });
  return result.rowsAffected > 0;
}

/** Delete a person and every stored embedding of them. */
export async function deleteKnownPerson(personId: string): Promise<boolean> {
  const db = (await getDatabase())!;
  const [, removed] = await db.batch([
    { sql: 'DELETE FROM known_face_embeddings WHERE person_id = ?', args: [personId] },
    { sql: 'DELETE FROM known_people WHERE id = ?', args: [personId] },
    { sql: 'DELETE FROM known_body_embeddings WHERE person_id = ?', args: [personId] },
  ]);
  return removed.rowsAffected > 0;
}

function parseEmbeddings(raw: unknown, min: number): number[][] {
  if (!Array.isArray(raw) || raw.length < min || raw.length > MAX_EMBEDDINGS) {
    throw new KnownPeopleError(`Cần ${min}-${MAX_EMBEDDINGS} mẫu khuôn mặt.`);
  }
  return raw.map((item) => {
    if (!Array.isArray(item)) throw new KnownPeopleError('Mẫu khuôn mặt không hợp lệ.');
    encodeEmbedding(item as number[]);
    return item as number[];
  });
}

function parseBodyEmbeddings(raw: unknown): number[][] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_BODY_EMBEDDINGS) {
    throw new KnownPeopleError(`Tối đa ${MAX_BODY_EMBEDDINGS} mẫu dáng người.`);
  }
  return raw.map((item) => {
    if (!Array.isArray(item)) throw new KnownPeopleError('Mẫu dáng người không hợp lệ.');
    encodeBodyEmbedding(item as number[]);
    return item as number[];
  });
}

export function closeKnownPeopleStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
}
