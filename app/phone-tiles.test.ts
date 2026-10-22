import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Detection } from './vision-base.ts';
import {
  PHONE_TILE_HOLD_MS,
  createPhoneTileState,
  heldPhoneTileDetections,
  isPhoneOrTablet,
  mapTileDetections,
  phoneTileToScan,
  phoneTiles,
  recordPhoneTileScan,
} from './phone-tiles.ts';

const phone = (y1: number, y2: number, score = 0.5): Detection => ({
  x1: 300, y1, x2: 420, y2, score, classId: 67, label: 'Điện thoại', group: 'phone',
});

test('only phones and tablets tile; Windows, Mac and Linux PCs do not', () => {
  assert.equal(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 }), true);
  assert.equal(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', platform: 'Linux armv8l', maxTouchPoints: 5 }), true);
  assert.equal(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0', platform: 'Win32', maxTouchPoints: 10 }), false);
  assert.equal(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.6 Safari', platform: 'MacIntel', maxTouchPoints: 0 }), false);
  assert.equal(isPhoneOrTablet({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0', platform: 'Linux x86_64', maxTouchPoints: 0 }), false);
  assert.equal(isPhoneOrTablet(undefined), false);
});

test('an upright 720x1280 frame is covered by three full-width squares; landscape is not tiled', () => {
  assert.deepEqual(phoneTiles(720, 1280), [{ y: 0, size: 720 }, { y: 280, size: 720 }, { y: 560, size: 720 }]);
  assert.deepEqual(phoneTiles(960, 540), []);
  assert.deepEqual(phoneTiles(720, 900), []);
  assert.deepEqual(phoneTiles(0, 1280), []);
});

test('tile boxes move down by the square offset', () => {
  assert.deepEqual(mapTileDetections([phone(10, 90)], { y: 280, size: 720 }).map((item) => [item.y1, item.y2]), [[290, 370]]);
});

test('every other cycle tiles, and the squares take turns while none finds a phone', () => {
  let state = createPhoneTileState();
  assert.equal(phoneTileToScan(state, 720, 1280, 2), null);
  assert.equal(phoneTileToScan(state, 1280, 720, 1), null);
  const seen: number[] = [];
  for (let cycle = 1; cycle <= 7; cycle += 2) {
    const tile = phoneTileToScan(state, 720, 1280, cycle);
    assert.ok(tile);
    seen.push(tile.y);
    state = recordPhoneTileScan(state, [], 3, cycle * 100);
  }
  assert.deepEqual(seen, [0, 280, 560, 0]);
});

test('a tile box counts after two agreeing scans of the square, then holds only briefly', () => {
  let state = createPhoneTileState();
  state = recordPhoneTileScan(state, [phone(700, 800)], 3, 1_000);
  assert.deepEqual(heldPhoneTileDetections(state, 1_100), [], 'one sighting is not enough');
  const first = phoneTileToScan(state, 720, 1280, 1);
  state = recordPhoneTileScan(state, [phone(705, 805)], 3, 1_400);
  assert.deepEqual(phoneTileToScan(state, 720, 1280, 1), first, 'stays on the square that is finding a phone');
  assert.equal(heldPhoneTileDetections(state, 1_500).length, 1);
  assert.deepEqual(heldPhoneTileDetections(state, 1_400 + PHONE_TILE_HOLD_MS + 1), []);
});

test('the loop tiles only on phones and leaves the PC path as it was', () => {
  const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  assert.match(page, /const tiling = isPhoneOrTablet\(navigator\);/);
  assert.match(page, /tiling && !phoneDetections\.length\s+\? phoneTileToScan/);
  assert.match(page, /} else if \(tiling && phoneDetections\.length\) {[\s\S]{0,80}} else if \(tiling\) {/);
});
