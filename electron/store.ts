import { app } from 'electron';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A camera the operator has added. `url` is the full RTSP address including
 * credentials when the camera needs them, which is why this file never leaves
 * the machine and is not synced anywhere. */
export type StoredCamera = {
  id: string;
  name: string;
  url: string;
  /** Cameras that publish H.265 need re-encoding: Chromium cannot decode HEVC,
   * so copying the stream through would produce a black picture. */
  transcode: boolean;
};

type StoreShape = { version: 1; cameras: StoredCamera[] };

const EMPTY: StoreShape = { version: 1, cameras: [] };

function storePath() {
  return join(app.getPath('userData'), 'cameras.json');
}

function isCamera(value: unknown): value is StoredCamera {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string' && item.id.length > 0
    && typeof item.name === 'string'
    && typeof item.url === 'string' && item.url.length > 0;
}

export function readCameras(): StoredCamera[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return [];
    const list = (parsed as StoreShape).cameras;
    if (!Array.isArray(list)) return [];
    // Filter rather than reject the file: one corrupt entry should not cost the
    // operator every other camera they configured.
    return list.filter(isCamera).map((item) => ({ ...item, transcode: Boolean(item.transcode) }));
  } catch {
    // Missing or unreadable file simply means nothing has been added yet.
    return [];
  }
}

export function writeCameras(cameras: StoredCamera[]) {
  const target = storePath();
  mkdirSync(dirname(target), { recursive: true });
  // Write beside the target and rename over it, so a crash mid-write cannot
  // leave a half-written file where a valid camera list used to be.
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...EMPTY, cameras }, null, 2), 'utf8');
  renameSync(temporary, target);
}
