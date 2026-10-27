import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CAMERA_STORE_CORRUPT,
  CameraStoreError,
  decodeEntries,
  readCameraFile,
  recordId,
  withAddedRecord,
  withoutRecord,
  writeCameraFile,
} from './camera-file.ts';

// A stand-in for safeStorage: reversible, and it refuses records sealed with a
// different "key", the way DPAPI does after a key change.
const KEY = 0x5a;
const seal = (value: string, key = KEY) => [key, ...Buffer.from(value, 'utf8').map((byte) => byte ^ key)];
const open = (bytes: number[]) => {
  if (bytes[0] !== KEY) throw new Error('The data is invalid.');
  return Buffer.from(bytes.slice(1).map((byte) => byte ^ KEY)).toString('utf8');
};
type Camera = { id: string; url: string };
const decode = (record: unknown): Camera => {
  const item = record as { id?: unknown; encryptedUrl?: unknown };
  if (typeof item?.id !== 'string' || !Array.isArray(item.encryptedUrl)) throw new Error('unreadable');
  return { id: item.id, url: open(item.encryptedUrl as number[]) };
};

function withStore(run: (path: string, directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'visionai-camera-file-'));
  try {
    run(join(directory, 'cameras.json'), directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const readable = { id: 'cam-a', name: 'A', source: 'rtsp', transcode: false, encryptedUrl: seal('rtsp://192.0.2.10/a') };
const unreadable = { id: 'cam-b', name: 'B', source: 'onvif', transcode: true, encryptedUrl: seal('rtsp://192.0.2.11/b', 0x11), encryptedOnvif: [9, 8, 7] };

test('a missing store is an empty list, and the first write creates it', () => {
  withStore((path) => {
    assert.deepEqual(readCameraFile(path), { version: 0, cameras: [] });
    writeCameraFile(path, [readable]);
    assert.deepEqual(readCameraFile(path), { version: 2, cameras: [readable] });
  });
});

test('a record that no longer decrypts survives adding and deleting other cameras unchanged', () => {
  withStore((path) => {
    writeFileSync(path, JSON.stringify({ version: 2, cameras: [readable, unreadable] }, null, 2));
    const original = JSON.stringify(unreadable);

    const entries = decodeEntries(readCameraFile(path).cameras, decode);
    assert.equal(entries[0].camera?.url, 'rtsp://192.0.2.10/a');
    assert.equal(entries[1].camera, null);

    const added = { id: 'cam-c', encryptedUrl: seal('rtsp://192.0.2.12/c') };
    writeCameraFile(path, withAddedRecord(entries, added));
    let stored = readCameraFile(path).cameras;
    assert.equal(stored.length, 3);
    assert.equal(JSON.stringify(stored[1]), original);

    const remaining = withoutRecord(decodeEntries(stored, decode), 'cam-a');
    assert.ok(remaining);
    writeCameraFile(path, remaining);
    stored = readCameraFile(path).cameras;
    assert.deepEqual(stored.map(recordId), ['cam-b', 'cam-c']);
    assert.equal(JSON.stringify(stored[0]), original);
  });
});

test('deleting an unknown id changes nothing, and records without an id are never matched', () => {
  const entries = decodeEntries([readable, { encryptedUrl: [1] }, null, 'junk'], decode);
  assert.equal(withoutRecord(entries, 'missing'), null);
  assert.equal(recordId(null), undefined);
  assert.equal(recordId({ id: '' }), undefined);
  assert.deepEqual(withAddedRecord(entries, readable).slice(1, 4), [{ encryptedUrl: [1] }, null, 'junk']);
});

test('a damaged or unknown store refuses to load and is left byte-for-byte as it was', () => {
  const damaged = [
    '',
    '{"version":2,"cameras":[{"id":"cam-a","encryptedUrl":[90,1',
    'null',
    '[]',
    '{"version":2}',
    '{"version":2,"cameras":{}}',
    '{"version":3,"cameras":[]}',
    '{"cameras":[]}',
  ];
  for (const contents of damaged) {
    withStore((path, directory) => {
      writeFileSync(path, contents);
      assert.throws(() => readCameraFile(path), (error: Error) => {
        assert.ok(error instanceof CameraStoreError);
        assert.equal(error.message, CAMERA_STORE_CORRUPT);
        // Safe for the remote renderer: the local path holds the Windows user name.
        assert.equal(error.message.includes(directory), false);
        return true;
      }, JSON.stringify(contents));
      assert.equal(readFileSync(path, 'utf8'), contents);
      assert.deepEqual(readdirSync(directory), ['cameras.json']);
    });
  }
});

test('a failed write leaves the old store intact and no temporary file behind', () => {
  withStore((path, directory) => {
    writeCameraFile(path, [readable]);
    const before = readFileSync(path, 'utf8');
    assert.throws(() => writeCameraFile(path, [readable, unreadable], {
      rename: () => { throw new Error('EPERM: operation not permitted'); },
    }), /EPERM/);
    assert.equal(readFileSync(path, 'utf8'), before);
    assert.deepEqual(readdirSync(directory), ['cameras.json']);
  });
});

test('a successful write replaces the store and leaves only the store', () => {
  withStore((path, directory) => {
    writeCameraFile(path, [readable]);
    writeCameraFile(path, [readable, unreadable]);
    assert.deepEqual(readdirSync(directory), ['cameras.json']);
    assert.equal(readCameraFile(path).cameras.length, 2);
  });
});
