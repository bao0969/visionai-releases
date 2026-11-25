/**
 * Enrolled people for known-person recognition.
 *
 * Stores a name, the operator's consent record and up to MAX_EMBEDDINGS face
 * embeddings (128 float32 each, base64) per person. No face photograph is ever
 * stored: the browser computes embeddings and sends only those. Embeddings are
 * biometric personal data, so they are only returned to an authenticated
 * dashboard session, and deleting a person deletes every embedding with it.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';

export const MAX_PEOPLE = 30;
export const MAX_EMBEDDINGS = 12;
export const EMBEDDING_DIMENSIONS = 128;
export const MAX_NAME_LENGTH = 60;

export type KnownPersonRecord = {
  id: string;
  name: string;
  consentAt: string;
  consentNote: string;
  createdAt: string;
  embeddings: number[][];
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
  ]);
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

export function decodeEmbedding(text: string): number[] {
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
  const [people, embeddings] = await db.batch([
    { sql: 'SELECT * FROM known_people ORDER BY created_at ASC' },
    { sql: 'SELECT person_id, embedding FROM known_face_embeddings ORDER BY created_at ASC' },
  ]);
  const byPerson = new Map<string, number[][]>();
  for (const row of embeddings.rows) {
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
  }));
}

/** Enrol a person with their first face samples. Consent must be affirmed by
 * the operator for this person; it is recorded with its time. */
export async function createKnownPerson(input: {
  name: unknown; consent: unknown; consentNote?: unknown; embeddings: unknown;
}): Promise<KnownPersonRecord> {
  if (input.consent !== true) {
    throw new KnownPeopleError('Cần xác nhận người này đã đồng ý cho lưu đặc trưng khuôn mặt.');
  }
  const name = cleanName(input.name);
  const embeddings = parseEmbeddings(input.embeddings, 1);
  const note = typeof input.consentNote === 'string' ? input.consentNote.trim().slice(0, 200) : '';
  const db = (await getDatabase())!;
  const count = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM known_people' });
  if (Number(count.rows[0]?.n ?? 0) >= MAX_PEOPLE) throw new KnownPeopleError(`Tối đa ${MAX_PEOPLE} người quen.`, 409);
  const id = `kp-${randomUUID()}`;
  const now = new Date().toISOString();
  await db.batch([
    { sql: 'INSERT INTO known_people (id, name, consent_at, consent_note, created_at) VALUES (?, ?, ?, ?, ?)', args: [id, name, now, note, now] },
    ...embeddings.map((e, i) => ({
      sql: 'INSERT INTO known_face_embeddings (id, person_id, embedding, created_at) VALUES (?, ?, ?, ?)',
      args: [`${id}-${randomUUID()}`, id, encodeEmbedding(e), new Date(Date.parse(now) + i).toISOString()],
    })),
  ]);
  return { id, name, consentAt: now, consentNote: note, createdAt: now, embeddings };
}

/** Add face samples to an enrolled person (oldest dropped beyond MAX_EMBEDDINGS). */
export async function addEmbeddings(personId: string, raw: unknown): Promise<number> {
  const embeddings = parseEmbeddings(raw, 1);
  const db = (await getDatabase())!;
  const exists = await db.execute({ sql: 'SELECT id FROM known_people WHERE id = ?', args: [personId] });
  if (!exists.rows.length) throw new KnownPeopleError('Không tìm thấy người này.', 404);
  const now = Date.now();
  const results = await db.batch([
    ...embeddings.map((e, i) => ({
      sql: 'INSERT INTO known_face_embeddings (id, person_id, embedding, created_at) VALUES (?, ?, ?, ?)',
      args: [`${personId}-${randomUUID()}`, personId, encodeEmbedding(e), new Date(now + i).toISOString()],
    })),
    {
      sql: `DELETE FROM known_face_embeddings WHERE person_id = ? AND id IN (
        SELECT id FROM known_face_embeddings WHERE person_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?)`,
      args: [personId, personId, MAX_EMBEDDINGS],
    },
    { sql: 'SELECT COUNT(*) AS n FROM known_face_embeddings WHERE person_id = ?', args: [personId] },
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

export function closeKnownPeopleStoreForTests() {
  database?.close();
  database = undefined;
  databasePromise = undefined;
}
