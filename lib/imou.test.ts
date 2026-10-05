import assert from 'node:assert/strict';
import test from 'node:test';

import { imouStreamId } from './imou.ts';

test('mặc định dùng luồng phụ SD (streamId 1)', () => {
  assert.equal(imouStreamId(undefined), 1);
  assert.equal(imouStreamId(''), 1);
  assert.equal(imouStreamId('sd'), 1);
  assert.equal(imouStreamId('1080p'), 1);
});

test('IMOU_STREAM_QUALITY=hd chọn luồng chính (streamId 0)', () => {
  assert.equal(imouStreamId('hd'), 0);
  assert.equal(imouStreamId(' HD '), 0);
});
