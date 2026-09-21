import type { Clip } from './clip-buffer.ts';

export type LocalClipMetadata = Readonly<{
  id: string;
  startMs: number;
  endMs: number;
  byteLength: number;
  createdAt: number;
}>;

export type LocalClipLimits = Readonly<{
  maxEntries: number;
  maxBytes: number;
}>;

type LocalClipRecord = LocalClipMetadata & { blob: Blob };

const DATABASE_NAME = 'visionai-evidence-v1';
const DATABASE_VERSION = 1;
const CLIP_STORE = 'clips';
let databasePromise: Promise<IDBDatabase> | null = null;
let writeQueue = Promise.resolve();

/**
 * Choose the newest records that fit the same count/byte bounds used by the
 * in-memory store. The newest clip is always retained even if it alone exceeds
 * the byte ceiling: dropping the evidence that was just cut is worse than
 * temporarily exceeding the intended footprint.
 */
export function boundLocalClipMetadata(
  entries: readonly LocalClipMetadata[],
  limits: LocalClipLimits,
): LocalClipMetadata[] {
  const newest = [...entries].sort((left, right) => (
    right.createdAt - left.createdAt || right.id.localeCompare(left.id)
  ));
  const kept: LocalClipMetadata[] = [];
  let bytes = 0;
  for (const entry of newest.slice(0, Math.max(1, limits.maxEntries))) {
    if (kept.length && bytes + entry.byteLength > limits.maxBytes) break;
    kept.push(entry);
    bytes += entry.byteLength;
  }
  return kept;
}

function unavailable() {
  return typeof indexedDB === 'undefined';
}

function openDatabase() {
  if (unavailable()) return Promise.reject(new Error('IndexedDB không khả dụng.'));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(CLIP_STORE)) {
        database.createObjectStore(CLIP_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error('Không mở được kho clip cục bộ.'));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('Kho clip cục bộ đang bị một phiên cũ giữ.'));
    };
  });
  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

/**
 * Keep a cut clip on this browser/device across refreshes. The bytes remain local
 * and are never uploaded to the hosted database. Writes are serialized so two
 * alerts confirmed in the same frame cannot race the retention calculation.
 */
export function persistLocalClip(
  id: string,
  clip: Clip,
  limits: LocalClipLimits,
): Promise<LocalClipMetadata | null> {
  const run = async () => {
    if (unavailable()) return null;
    const database = await openDatabase();
    const createdAt = Date.now();
    const metadata: LocalClipMetadata = {
      id,
      startMs: clip.startMs,
      endMs: clip.endMs,
      byteLength: clip.byteLength,
      createdAt,
    };
    const record: LocalClipRecord = {
      ...metadata,
      blob: new Blob([...clip.parts], { type: 'video/mp4' }),
    };

    const read = database.transaction(CLIP_STORE, 'readonly');
    // Subscribe before the request can complete. IndexedDB may fire `complete`
    // in the microtask gap after onsuccess; attaching the handler afterwards can
    // otherwise leave this Promise waiting forever on fast engines.
    const readDone = transactionDone(read);
    const current = await requestResult(read.objectStore(CLIP_STORE).getAll()) as LocalClipRecord[];
    await readDone;

    const candidates = [metadata, ...current.filter((entry) => entry.id !== id)];
    const keep = new Set(boundLocalClipMetadata(candidates, limits).map((entry) => entry.id));
    const write = database.transaction(CLIP_STORE, 'readwrite');
    const writeDone = transactionDone(write);
    const store = write.objectStore(CLIP_STORE);
    for (const old of current) {
      if (!keep.has(old.id)) store.delete(old.id);
    }
    if (keep.has(id)) store.put(record);
    await writeDone;
    return keep.has(id) ? metadata : null;
  };

  const result = writeQueue.then(run, run);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

export async function localClipMetadata(ids?: readonly string[]): Promise<LocalClipMetadata[]> {
  if (unavailable()) return [];
  const database = await openDatabase();
  const transaction = database.transaction(CLIP_STORE, 'readonly');
  const done = transactionDone(transaction);
  const records = await requestResult(transaction.objectStore(CLIP_STORE).getAll()) as LocalClipRecord[];
  await done;
  const wanted = ids ? new Set(ids) : null;
  return records
    .filter((record) => !wanted || wanted.has(record.id))
    .map((record) => ({
      id: record.id,
      startMs: record.startMs,
      endMs: record.endMs,
      byteLength: record.byteLength,
      createdAt: record.createdAt,
    }))
    .sort((left, right) => right.createdAt - left.createdAt);
}

export async function localClipBlob(id: string): Promise<Blob | null> {
  if (unavailable()) return null;
  const database = await openDatabase();
  const transaction = database.transaction(CLIP_STORE, 'readonly');
  const done = transactionDone(transaction);
  const record = await requestResult(transaction.objectStore(CLIP_STORE).get(id)) as LocalClipRecord | undefined;
  await done;
  return record?.blob ?? null;
}

export async function clearLocalClips(): Promise<void> {
  if (unavailable()) return;
  const database = await openDatabase();
  const transaction = database.transaction(CLIP_STORE, 'readwrite');
  const done = transactionDone(transaction);
  transaction.objectStore(CLIP_STORE).clear();
  await done;
}
