import assert from 'node:assert/strict';
import test from 'node:test';
import { createFmp4FragmentAssembler } from './fmp4-fragments.ts';

function box(type: string, payloadSize = 8) {
  const size = 8 + payloadSize;
  const bytes = new Uint8Array(size);
  bytes[0] = (size >>> 24) & 0xff;
  bytes[1] = (size >>> 16) & 0xff;
  bytes[2] = (size >>> 8) & 0xff;
  bytes[3] = size & 0xff;
  bytes.set([...type].map((char) => char.charCodeAt(0)), 4);
  for (let index = 8; index < size; index += 1) bytes[index] = index & 0xff;
  return bytes;
}

function join(...parts: Uint8Array<ArrayBuffer>[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

const INIT = join(box('ftyp'), box('moov', 24));
const FRAGMENT_A = join(box('moof', 20), box('mdat', 40));
const FRAGMENT_B = join(box('moof', 24), box('mdat', 48));
const FRAGMENT_C = join(box('moof', 16), box('mdat', 32));

test('init segment có thể trải qua nhiều IPC chunk trước moof đầu tiên', () => {
  const assembler = createFmp4FragmentAssembler();
  const first = assembler.push(INIT.subarray(0, 13), 1_000);
  assert.equal(first.initSegment, undefined);
  assert.equal(first.fragments.length, 0);

  const second = assembler.push(join(INIT.subarray(13), FRAGMENT_A.subarray(0, 8)), 1_050);
  assert.deepEqual(second.initSegment, INIT);
  assert.equal(second.fragments.length, 0, 'moof đầu tiên mới mở fragment, chưa đóng nó');
});

test('header moof bị cắt giữa hai chunk vẫn tạo đúng một fragment', () => {
  const assembler = createFmp4FragmentAssembler();
  assembler.push(INIT, 2_000);

  // Cắt ngay giữa 4 byte tên box "moof".
  const cut = 6;
  assembler.push(FRAGMENT_A.subarray(0, cut), 2_100);
  const middle = assembler.push(FRAGMENT_A.subarray(cut), 2_120);
  assert.equal(middle.fragments.length, 0);

  const closed = assembler.push(FRAGMENT_B.subarray(0, 8), 3_000);
  assert.equal(closed.fragments.length, 1);
  assert.deepEqual(closed.fragments[0].bytes, FRAGMENT_A);
  assert.equal(closed.fragments[0].keyframe, true);
});

test('moof nằm giữa một IPC chunk vẫn là ranh giới, không phải đầu chunk mới tính', () => {
  const assembler = createFmp4FragmentAssembler();
  assembler.push(join(INIT, FRAGMENT_A), 4_000);

  // Phần cuối A và đầu B có thể bị hệ điều hành gộp vào cùng một lần đọc.
  const result = assembler.push(join(FRAGMENT_B, FRAGMENT_C.subarray(0, 8)), 5_000);
  assert.equal(result.fragments.length, 2);
  assert.deepEqual(result.fragments[0].bytes, FRAGMENT_A);
  assert.deepEqual(result.fragments[1].bytes, FRAGMENT_B);
});

test('không nhầm chữ moof nằm trong payload mdat thành box top-level', () => {
  const assembler = createFmp4FragmentAssembler();
  assembler.push(INIT, 6_000);
  const payloadMoof = FRAGMENT_A.slice();
  payloadMoof.set([0, 0, 0, 16, 0x6d, 0x6f, 0x6f, 0x66], payloadMoof.byteLength - 12);

  const result = assembler.push(join(payloadMoof, FRAGMENT_B.subarray(0, 8)), 7_000);
  assert.equal(result.fragments.length, 1);
  assert.deepEqual(result.fragments[0].bytes, payloadMoof);
});

test('reset bỏ fragment dở dang của attach cũ', () => {
  const assembler = createFmp4FragmentAssembler();
  assembler.push(join(INIT, FRAGMENT_A.subarray(0, 20)), 8_000);
  assembler.reset();

  const after = assembler.push(join(INIT, FRAGMENT_B, FRAGMENT_C.subarray(0, 8)), 9_000);
  assert.deepEqual(after.initSegment, INIT);
  assert.equal(after.fragments.length, 1);
  assert.deepEqual(after.fragments[0].bytes, FRAGMENT_B);
});
