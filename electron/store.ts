import { app, safeStorage } from 'electron';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactCredentials } from './stream-sessions';
import { validateCameraUrl } from './camera-url';
import {
  CAMERA_STORE_WRITE_FAILED,
  CAMERA_STORE_CORRUPT,
  CameraStoreError,
  decodeEntries,
  readCameraFile,
  withAddedRecord,
  withoutRecord,
  writeCameraFile,
  type DecodedEntry,
} from './camera-file';

export type CameraSource = 'rtsp' | 'onvif';

/** Internal record. The renderer never receives `url`, because it can contain
 * a camera password. */
export type StoredCamera = {
  id: string;
  name: string;
  url: string;
  source: CameraSource;
  transcode: boolean;
  onvifHost?: string;
  onvifPort?: number;
  onvifUsername?: string;
  onvifPassword?: string;
};

export type CameraSummary = {
  id: string;
  name: string;
  source: CameraSource;
  transcode: boolean;
  address: string;
};
export type CameraInput = {
  name?: string;
  url: string;
  source?: CameraSource;
  transcode?: boolean;
  onvifHost?: string;
  onvifPort?: number;
  onvifUsername?: string;
  onvifPassword?: string;
};

type EncryptedCamera = Omit<StoredCamera, 'url' | 'onvifHost' | 'onvifPort' | 'onvifUsername' | 'onvifPassword'> & {
  encryptedUrl: number[];
  encryptedOnvif?: number[];
};
type LegacyCamera = Partial<StoredCamera>;

function storePath() {
  return join(app.getPath('userData'), 'cameras.json');
}

function encrypt(value: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows chưa cung cấp kho mã hóa để lưu mật khẩu camera.');
  }
  return [...safeStorage.encryptString(value)];
}

function decrypt(encryptedValue: number[]) {
  return safeStorage.decryptString(Buffer.from(encryptedValue));
}

function validSource(value: unknown): value is CameraSource {
  return value === 'rtsp' || value === 'onvif';
}

function normalize(input: CameraInput, id: string = randomUUID()): StoredCamera {
  const url = validateCameraUrl(input.url);
  const onvifHost = input.onvifHost?.trim();
  const onvifPort = Number(input.onvifPort);
  return {
    id,
    name: input.name?.trim().slice(0, 80) || `Camera ${new URL(url).hostname}`,
    url,
    source: validSource(input.source) ? input.source : 'rtsp',
    transcode: Boolean(input.transcode),
    ...(onvifHost && Number.isInteger(onvifPort) && onvifPort > 0 && onvifPort <= 65_535 ? {
      onvifHost,
      onvifPort,
      onvifUsername: input.onvifUsername || '',
      onvifPassword: input.onvifPassword || '',
    } : {}),
  };
}

function encodeCamera({ url, onvifHost, onvifPort, onvifUsername, onvifPassword, ...camera }: StoredCamera): EncryptedCamera {
  return {
    ...camera,
    encryptedUrl: encrypt(url),
    ...(onvifHost && onvifPort ? {
      encryptedOnvif: encrypt(JSON.stringify({ host: onvifHost, port: onvifPort, username: onvifUsername || '', password: onvifPassword || '' })),
    } : {}),
  };
}

/** Throws for anything that is not a readable record; the caller keeps the raw
 * record so it survives the next write. */
function decodeCamera(record: unknown): StoredCamera {
  const item = record as Partial<EncryptedCamera> | null;
  // Without its own id a record would get a fresh random one on every read and
  // could never be addressed again.
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id || !Array.isArray(item.encryptedUrl)) {
    throw new Error('Bản ghi camera không đọc được.');
  }
  const onvif = item.encryptedOnvif
    ? JSON.parse(decrypt(item.encryptedOnvif)) as { host?: unknown; port?: unknown; username?: unknown; password?: unknown }
    : undefined;
  return normalize({
    name: item.name,
    url: decrypt(item.encryptedUrl),
    source: item.source,
    transcode: item.transcode,
    onvifHost: typeof onvif?.host === 'string' ? onvif.host : undefined,
    onvifPort: typeof onvif?.port === 'number' ? onvif.port : undefined,
    onvifUsername: typeof onvif?.username === 'string' ? onvif.username : undefined,
    onvifPassword: typeof onvif?.password === 'string' ? onvif.password : undefined,
  }, item.id);
}

function write(cameras: readonly unknown[]) {
  try {
    writeCameraFile(storePath(), cameras);
  } catch (error) {
    // fs errors quote the full path, which holds the Windows user name.
    console.warn(`[store] ${redactCredentials(error instanceof Error ? error.message : String(error))}`);
    throw new CameraStoreError(CAMERA_STORE_WRITE_FAILED);
  }
}

/**
 * Every record in the store, decoded where possible. Throws, rather than
 * pretending the store is empty, when the file exists but cannot be read; only
 * a missing file is an empty list.
 */
function loadEntries(): DecodedEntry<StoredCamera>[] {
  const file = readCameraFile(storePath());
  if (file.version !== 1) return decodeEntries(file.cameras, decodeCamera);

  // Migrate a valid plaintext v1 store once. Any invalid record stops migration
  // and preserves the original file for repair; never discard recoverable data.
  const migrated = (file.cameras as LegacyCamera[]).map((item) => {
    try {
      if (!item || typeof item.url !== 'string') throw new CameraStoreError(CAMERA_STORE_CORRUPT);
      return normalize({
        name: typeof item.name === 'string' ? item.name : undefined,
        url: item.url,
        source: validSource(item.source) ? item.source : 'rtsp',
        transcode: item.transcode,
      }, typeof item.id === 'string' && item.id ? item.id : randomUUID());
    } catch {
      throw new CameraStoreError(CAMERA_STORE_CORRUPT);
    }
  });
  // Encrypting can fail (no OS key store); that must stop the migration, not
  // turn into an empty list that the next add would write over the v1 file.
  const entries = migrated.map((camera) => ({ record: encodeCamera(camera), camera }));
  write(entries.map((entry) => entry.record));
  return entries;
}

export function readCameras(): StoredCamera[] {
  return loadEntries().flatMap((entry) => entry.camera ? [entry.camera] : []);
}

export function summarize(camera: StoredCamera): CameraSummary {
  const parsed = new URL(camera.url);
  return {
    id: camera.id,
    name: camera.name,
    source: camera.source,
    transcode: camera.transcode,
    // The renderer is the remote web app. Dropping userinfo and the query is not
    // enough: some DVR firmwares put the login in the path itself.
    address: redactCredentials(`${parsed.protocol}//${parsed.host}${parsed.pathname}`),
  };
}

export function listCameras() {
  return readCameras().map(summarize);
}

export function addCamera(input: CameraInput) {
  const entries = loadEntries();
  const camera = normalize(input);
  if (entries.some((entry) => entry.camera?.url === camera.url)) {
    throw new Error('Camera này đã có trong danh sách.');
  }
  // Records that did not decode are written back exactly as they were read.
  write(withAddedRecord(entries, encodeCamera(camera)));
  return listCameras();
}

export function deleteCamera(id: string) {
  const remaining = withoutRecord(loadEntries(), id);
  if (!remaining) throw new Error('Không tìm thấy camera.');
  write(remaining);
  return listCameras();
}
