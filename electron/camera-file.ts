/**
 * Reading and writing `cameras.json` without ever losing a record.
 *
 * The store used to answer every failure with an empty list: a missing file, a
 * truncated one, a version it did not know, or a record Windows could no longer
 * decrypt. The next add or delete then rewrote the file from what it had
 * managed to read, and every other camera was gone for good — including records
 * that would have decrypted again once the key came back.
 *
 * Here only a missing file means "no cameras". Anything else that cannot be
 * read refuses the change and leaves the file exactly as it was. Records that
 * do not decode are carried through every write untouched.
 *
 * Free of `electron` and of relative imports, so it runs under `node --test`
 * against a temporary directory with a fake cipher. See electron/tsconfig.json.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Fixed, operator-facing text. It names the file but not its full path, which
 * contains the Windows user name and travels to the remote renderer. */
export const CAMERA_STORE_CORRUPT =
  'Danh sách camera (cameras.json trong thư mục dữ liệu VisionAI) bị hỏng hoặc sai định dạng. VisionAI giữ nguyên tệp và không ghi đè. Hãy sao lưu tệp này rồi khôi phục bản tốt, hoặc đổi tên nó để bắt đầu danh sách mới.';
export const CAMERA_STORE_UNREADABLE =
  'Không đọc được danh sách camera (cameras.json trong thư mục dữ liệu VisionAI). Kiểm tra quyền truy cập tệp hoặc phần mềm đang khóa nó, rồi thử lại.';
export const CAMERA_STORE_WRITE_FAILED =
  'Không ghi được danh sách camera. Danh sách cũ vẫn được giữ nguyên; kiểm tra dung lượng ổ đĩa và quyền ghi rồi thử lại.';

export class CameraStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CameraStoreError';
  }
}

/** `version: 0` means the file does not exist yet. */
export type CameraFile = { version: 0 | 1 | 2; cameras: unknown[] };

export type DecodedEntry<T> = { record: unknown; camera: T | null };

export function readCameraFile(path: string): CameraFile {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { version: 0, cameras: [] };
    throw new CameraStoreError(CAMERA_STORE_UNREADABLE);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CameraStoreError(CAMERA_STORE_CORRUPT);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CameraStoreError(CAMERA_STORE_CORRUPT);
  const { version, cameras } = parsed as { version?: unknown; cameras?: unknown };
  // An unknown version is refused too: it is most likely a newer build's file,
  // and rewriting it in this format would throw away whatever that build added.
  if ((version !== 1 && version !== 2) || !Array.isArray(cameras)) throw new CameraStoreError(CAMERA_STORE_CORRUPT);
  return { version, cameras };
}

/** Decode each record; one that throws is kept as an opaque record. */
export function decodeEntries<T>(records: readonly unknown[], decode: (record: unknown) => T): DecodedEntry<T>[] {
  return records.map((record) => {
    try {
      return { record, camera: decode(record) };
    } catch {
      return { record, camera: null };
    }
  });
}

/** The id stored on a record, readable or not. */
export function recordId(record: unknown): string | undefined {
  if (!record || typeof record !== 'object') return undefined;
  const id = (record as { id?: unknown }).id;
  return typeof id === 'string' && id ? id : undefined;
}

/** The records to write after adding one. Existing records are the same values
 * that were read, so an unreadable one is written back exactly as it was. */
export function withAddedRecord<T>(entries: readonly DecodedEntry<T>[], record: unknown): unknown[] {
  return [...entries.map((entry) => entry.record), record];
}

/** The records to write after deleting `id`, or null when no record has it. */
export function withoutRecord<T>(entries: readonly DecodedEntry<T>[], id: string): unknown[] | null {
  if (!entries.some((entry) => recordId(entry.record) === id)) return null;
  return entries.filter((entry) => recordId(entry.record) !== id).map((entry) => entry.record);
}

export type CameraFileIo = {
  rename: (from: string, to: string) => void;
};

const defaultIo: CameraFileIo = { rename: renameSync };

/**
 * Replace the file atomically and durably: write a fresh temporary file, fsync
 * it, then rename it over the old one. On any failure the temporary file is
 * removed and the old file is untouched.
 */
export function writeCameraFile(path: string, cameras: readonly unknown[], io: CameraFileIo = defaultIo) {
  const contents = JSON.stringify({ version: 2, cameras }, null, 2);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd: number | undefined;
  try {
    // `wx`: never write through a file someone else left at this name.
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, contents, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    io.rename(temporary, path);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already failing */ }
    }
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    throw error;
  }
  syncDirectory(dirname(path));
}

/** Make the rename itself durable where the platform allows it. Windows cannot
 * open a directory for fsync; NTFS journals the rename instead. */
function syncDirectory(directory: string) {
  let fd: number | undefined;
  try {
    fd = openSync(directory, 'r');
    fsyncSync(fd);
  } catch {
    // Not supported here; the file data itself is already on disk.
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}
