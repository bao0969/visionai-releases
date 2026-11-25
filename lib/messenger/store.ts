/**
 * Who receives Messenger alerts from the owner's Facebook Page, and when they
 * last wrote to it.
 *
 * Messenger identifies people by a page-scoped id (PSID) that only appears
 * when that person messages the Page, so the owner pairs by sending a one-time
 * code shown on the authenticated dashboard to the Page. The webhook
 * (app/api/messenger/webhook) checks Meta's signature, and a message carrying
 * the current code makes its sender the recipient. Anyone can message a Page;
 * only someone who can see the dashboard knows the code, codes expire after 10
 * minutes and are stored hashed, and too many wrong codes cancel pairing.
 *
 * Meta lets a Page message someone only within 24 h of their last message to
 * it, so every message from the recipient refreshes `last_message_at`, and the
 * dashboard shows when that window closes.
 */

import path from 'node:path';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { createDatabaseAdapter, DatabaseUnavailableError, type DatabaseAdapter } from '../db/adapter.ts';

export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const PAIRING_MAX_FAILURES = 20;
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type MessengerLink = Readonly<{
  recipientPsid: string | null;
  pairedAt: string | null;
  lastMessageAt: string | null;
  pairingExpiresAt: string | null;
}>;

let databasePromise: Promise<DatabaseAdapter> | undefined;

export async function migrateMessengerStore(db: DatabaseAdapter): Promise<void> {
  await db.batch([
    { sql: `CREATE TABLE IF NOT EXISTS messenger_link (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      recipient_psid TEXT,
      paired_at TEXT,
      last_message_at TEXT,
      pairing_code_hash TEXT,
      pairing_expires_at TEXT,
      pairing_failures INTEGER NOT NULL DEFAULT 0
    )` },
    { sql: 'INSERT OR IGNORE INTO messenger_link (id) VALUES (1)' },
  ]);
}

async function getDatabase(): Promise<DatabaseAdapter> {
  if (databasePromise) return databasePromise;
  const attempt = (async () => {
    const filename = process.env.VISIONAI_MESSENGER_DB
      || process.env.VISIONAI_ALERT_HISTORY_DB
      || path.join(process.cwd(), 'data', 'alert-history.db');
    let db: DatabaseAdapter | undefined;
    try {
      db = createDatabaseAdapter({ localFilename: filename });
      await migrateMessengerStore(db);
      return db;
    } catch (error) {
      db?.close();
      if (error instanceof DatabaseUnavailableError) throw error;
      throw new DatabaseUnavailableError('Không mở được kho cấu hình Messenger.', { cause: error });
    }
  })();
  databasePromise = attempt.catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  return databasePromise;
}

const hash = (code: string) => createHash('sha256').update(`visionai-messenger:${code}`).digest('hex');

/** "VS-ABCD-EFGH": 8 characters from a 32-letter alphabet without look-alikes. */
export function newPairingCode(): string {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `VS-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** The code inside a message, tolerant of case, spaces and missing dashes. */
export function extractPairingCode(text: string): string | null {
  const compact = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const match = /VS([A-HJ-NP-Z2-9]{8})/.exec(compact);
  return match ? `VS-${match[1].slice(0, 4)}-${match[1].slice(4)}` : null;
}

export async function readMessengerLink(): Promise<MessengerLink> {
  const db = await getDatabase();
  const row = (await db.execute({ sql: 'SELECT * FROM messenger_link WHERE id = 1' })).rows[0] ?? {};
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const expires = text(row.pairing_expires_at);
  return {
    recipientPsid: text(row.recipient_psid),
    pairedAt: text(row.paired_at),
    lastMessageAt: text(row.last_message_at),
    pairingExpiresAt: expires && Date.parse(expires) > Date.now() && text(row.pairing_code_hash) ? expires : null,
  };
}

/** Start pairing: returns the code to show once. Replaces any earlier code. */
export async function startPairing(now = Date.now()): Promise<{ code: string; expiresAt: string }> {
  const db = await getDatabase();
  const code = newPairingCode();
  const expiresAt = new Date(now + PAIRING_TTL_MS).toISOString();
  await db.execute({
    sql: 'UPDATE messenger_link SET pairing_code_hash = ?, pairing_expires_at = ?, pairing_failures = 0 WHERE id = 1',
    args: [hash(code), expiresAt],
  });
  return { code, expiresAt };
}

export type IncomingOutcome = 'paired' | 'refreshed' | 'wrong-code' | 'ignored';

/**
 * One message a person sent to the Page (from the verified webhook).
 * The current recipient refreshes the 24 h window; a valid pairing code makes
 * its sender the recipient; anything else from anyone else is ignored.
 */
export async function recordIncomingMessage(psid: string, text: string, sentAtMs: number, now = Date.now()): Promise<IncomingOutcome> {
  if (!/^\d{5,32}$/.test(psid)) return 'ignored';
  const db = await getDatabase();
  const row = (await db.execute({ sql: 'SELECT * FROM messenger_link WHERE id = 1' })).rows[0] ?? {};
  const sentAt = new Date(Number.isFinite(sentAtMs) && sentAtMs > 0 ? Math.min(sentAtMs, now) : now).toISOString();
  const code = extractPairingCode(text);
  const storedHash = typeof row.pairing_code_hash === 'string' ? row.pairing_code_hash : '';
  const live = storedHash && typeof row.pairing_expires_at === 'string' && Date.parse(row.pairing_expires_at) > now;
  if (code && live) {
    const a = Buffer.from(hash(code), 'hex'), b = Buffer.from(storedHash, 'hex');
    if (a.length === b.length && timingSafeEqual(a, b)) {
      await db.execute({
        sql: `UPDATE messenger_link SET recipient_psid = ?, paired_at = ?, last_message_at = ?,
          pairing_code_hash = NULL, pairing_expires_at = NULL, pairing_failures = 0 WHERE id = 1`,
        args: [psid, new Date(now).toISOString(), sentAt],
      });
      return 'paired';
    }
    const failures = Number(row.pairing_failures ?? 0) + 1;
    await db.execute({
      sql: failures >= PAIRING_MAX_FAILURES
        ? 'UPDATE messenger_link SET pairing_code_hash = NULL, pairing_expires_at = NULL, pairing_failures = ? WHERE id = 1'
        : 'UPDATE messenger_link SET pairing_failures = ? WHERE id = 1',
      args: [failures],
    });
    return 'wrong-code';
  }
  if (row.recipient_psid === psid) {
    await db.execute({
      sql: 'UPDATE messenger_link SET last_message_at = ? WHERE id = 1 AND (last_message_at IS NULL OR last_message_at < ?)',
      args: [sentAt, sentAt],
    });
    return 'refreshed';
  }
  return 'ignored';
}

export async function unpairMessenger(): Promise<void> {
  const db = await getDatabase();
  await db.execute({
    sql: `UPDATE messenger_link SET recipient_psid = NULL, paired_at = NULL, last_message_at = NULL,
      pairing_code_hash = NULL, pairing_expires_at = NULL, pairing_failures = 0 WHERE id = 1`,
  });
}

/** Explicit MESSENGER_RECIPIENT_ID wins; otherwise the paired person, if any. */
export async function messengerRecipient(): Promise<string | null> {
  const fromEnv = process.env.MESSENGER_RECIPIENT_ID?.trim();
  if (fromEnv) return fromEnv;
  try {
    return (await readMessengerLink()).recipientPsid;
  } catch {
    return null;
  }
}

export function closeMessengerStoreForTests() {
  void databasePromise?.then((db) => db.close()).catch(() => {});
  databasePromise = undefined;
}
