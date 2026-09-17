/**
 * The manifest the runtime loads is not the manifest on disk, and these lock the
 * difference down.
 *
 * `normalizeManifest` replaces the `phone` and `posture` entries with the shared
 * COCO detector, because the custom exports those two keys name were never
 * shipped. Two things about that were silently fragile:
 *
 *   - the class list came from `manifest.phoneFallback.classes`, an entry that
 *     is `published: false` with 117 external-data files that have never
 *     existed. Deleting that dead entry — an obvious cleanup — would have left
 *     the two primary detectors decoding against `undefined`.
 *   - class ids 0 and 67 are read as literals by the detection loop, so the
 *     order of the list is a contract with the weights, not a display label.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  COCO_CLASSES,
  normalizeManifest,
  SHARED_COCO_MODEL_URL,
  type ModelManifest,
} from './vision-base.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function shippedManifest(): ModelManifest {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, 'public', 'models', 'manifest.json'), 'utf8'),
  ) as ModelManifest;
}

test('class ids the detection loop hard-codes still name the right COCO classes', () => {
  // app/page.tsx decodes phone with `new Set([67])` and posture with
  // `new Set([0])`. If the order ever shifts, those become a different object.
  assert.equal(COCO_CLASSES[0], 'person');
  assert.equal(COCO_CLASSES[67], 'cell phone');
  assert.equal(COCO_CLASSES.length, 80);
});

test('phone and posture are rewritten onto the one detector that ships', () => {
  const manifest = normalizeManifest(shippedManifest());

  for (const key of ['phone', 'posture'] as const) {
    assert.equal(manifest[key].url, SHARED_COCO_MODEL_URL, `${key} phải dùng COCO detector`);
    assert.deepEqual(manifest[key].classes, [...COCO_CLASSES], `${key} phải mang đủ 80 lớp COCO`);
    assert.deepEqual(manifest[key].externalData, [], `${key} không được khai báo external data`);
  }

  // One session serves both keys, and app/page.tsx finds that by comparing URLs.
  assert.equal(manifest.phone.url, manifest.posture.url);
});

test('normalizing twice changes nothing', () => {
  const once = normalizeManifest(shippedManifest());
  assert.deepEqual(normalizeManifest(once), once);
});

test('the rewrite does not depend on the unpublished phoneFallback entry', () => {
  // The exact cleanup that used to break decoding: drop the dead entry and the
  // primary detectors must still come out whole.
  const withoutDeadEntry = shippedManifest();
  delete (withoutDeadEntry as Partial<ModelManifest>).phoneFallback;

  const manifest = normalizeManifest(withoutDeadEntry as ModelManifest);
  assert.deepEqual(manifest.phone.classes, [...COCO_CLASSES]);
  assert.deepEqual(manifest.posture.classes, [...COCO_CLASSES]);
});

test('phone and posture keep independent class arrays', () => {
  // They are rewritten from one source list; sharing the array would let a
  // caller mutating one detector's classes silently retarget the other.
  const manifest = normalizeManifest(shippedManifest());
  assert.notEqual(manifest.phone.classes, manifest.posture.classes);
  assert.notEqual(manifest.phone.classes, COCO_CLASSES as unknown as string[]);
});

test('every entry the runtime publishes declares an integrity contract', () => {
  // The registry refuses to verify what the manifest does not describe; this is
  // the same rule scripts/check-model-manifest.ts enforces against disk.
  const manifest = normalizeManifest(shippedManifest());

  for (const [key, entry] of Object.entries(manifest)) {
    if (entry.published === false) continue;
    assert.equal(typeof entry.sha256, 'string', `${key} thiếu sha256`);
    assert.match(entry.sha256 as string, /^[0-9a-f]{64}$/, `${key} có sha256 sai định dạng`);
    assert.ok(Array.isArray(entry.inputShape) && entry.inputShape.length === 4, `${key} thiếu inputShape`);
    assert.ok(entry.classes.length > 0, `${key} có classes rỗng`);
  }
});
