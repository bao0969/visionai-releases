import { app, safeStorage } from 'electron';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type CameraSource = 'rtsp' | 'onvif';

/** Internal record. The renderer never receives `url`, because it can contain
 * a camera password. */
export type StoredCamera = {
  id: string;
  name: string;
  url: string;
  source: CameraSource;
  transcode: boolean;
};

export type CameraSummary = Omit<StoredCamera, 'url'> & { address: string };
export type CameraInput = {
  name?: string;
  url: string;
  source?: CameraSource;
  transcode?: boolean;
};

type EncryptedCamera = Omit<StoredCamera, 'url'> & { encryptedUrl: number[] };
type StoreV2 = { version: 2; cameras: EncryptedCamera[] };
type LegacyStore = { version: 1; cameras: Array<Partial<StoredCamera>> };

const EMPTY: StoreV2 = { version: 2, cameras: [] };

function storePath() {
  return join(app.getPath('userData'), 'cameras.json');
}

function validateUrl(raw: string) {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Địa chỉ camera không hợp lệ.');
  }
  if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'rtsps:') {
    throw new Error('Địa chỉ camera phải bắt đầu bằng rtsp:// hoặc rtsps://');
  }
  if (!parsed.hostname) throw new Error('Địa chỉ camera thiếu tên máy hoặc IP.');
  return parsed.toString();
}

function encryptUrl(url: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows chưa cung cấp kho mã hóa để lưu mật khẩu camera.');
  }
  return [...safeStorage.encryptString(url)];
}

function decryptUrl(encryptedUrl: number[]) {
  return safeStorage.decryptString(Buffer.from(encryptedUrl));
}

function validSource(value: unknown): value is CameraSource {
  return value === 'rtsp' || value === 'onvif';
}

function normalize(input: CameraInput, id: string = randomUUID()): StoredCamera {
  const url = validateUrl(input.url);
  return {
    id,
    name: input.name?.trim().slice(0, 80) || `Camera ${new URL(url).hostname}`,
    url,
    source: validSource(input.source) ? input.source : 'rtsp',
    transcode: Boolean(input.transcode),
  };
}

function writeInternal(cameras: StoredCamera[]) {
  const target = storePath();
  mkdirSync(dirname(target), { recursive: true });
  const stored: StoreV2 = {
    ...EMPTY,
    cameras: cameras.map(({ url, ...camera }) => ({ ...camera, encryptedUrl: encryptUrl(url) })),
  };
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, JSON.stringify(stored, null, 2), 'utf8');
  renameSync(temporary, target);
}

/** Read and transparently migrate the old plaintext v1 store. */
export function readCameras(): StoredCamera[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as StoreV2 | LegacyStore;
    if (!Array.isArray(parsed.cameras)) return [];
    if (parsed.version === 2) {
      return parsed.cameras.flatMap((item) => {
        try {
          return [normalize({
            name: item.name,
            url: decryptUrl(item.encryptedUrl),
            source: item.source,
            transcode: item.transcode,
          }, item.id)];
        } catch {
          return [];
        }
      });
    }

    const migrated = parsed.cameras.flatMap((item) => {
      try {
        if (typeof item.url !== 'string') return [];
        return [normalize({
          name: typeof item.name === 'string' ? item.name : undefined,
          url: item.url,
          source: validSource(item.source) ? item.source : 'rtsp',
          transcode: item.transcode,
        }, typeof item.id === 'string' && item.id ? item.id : randomUUID())];
      } catch {
        return [];
      }
    });
    writeInternal(migrated);
    return migrated;
  } catch {
    return [];
  }
}

export function summarize(camera: StoredCamera): CameraSummary {
  const parsed = new URL(camera.url);
  return {
    id: camera.id,
    name: camera.name,
    source: camera.source,
    transcode: camera.transcode,
    address: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
  };
}

export function listCameras() {
  return readCameras().map(summarize);
}

export function addCamera(input: CameraInput) {
  const cameras = readCameras();
  const camera = normalize(input);
  if (cameras.some((item) => item.url === camera.url)) {
    throw new Error('Camera này đã có trong danh sách.');
  }
  writeInternal([...cameras, camera]);
  return listCameras();
}

export function deleteCamera(id: string) {
  const cameras = readCameras();
  if (!cameras.some((item) => item.id === id)) throw new Error('Không tìm thấy camera.');
  writeInternal(cameras.filter((item) => item.id !== id));
  return listCameras();
}
