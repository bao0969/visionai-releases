import assert from 'node:assert/strict';
import test from 'node:test';
import { benchmarkDecisionCore, benchmarkFrame } from './decision-benchmark.ts';

/**
 * The regression gate for the decision core.
 *
 * Two instruments, because they catch different things and only one of them is
 * trustworthy on a machine we do not control.
 *
 * Measured on this machine while it was busy, over three runs: the per-frame
 * cost moved by about 40% between runs, while the 4x-people ratio stayed within
 * 4.67-5.25. A shared CI runner is at least that noisy. So the ratio is the
 * sharp instrument and the absolute ceiling is deliberately loose — it exists to
 * catch something an order of magnitude wrong, and it is not evidence about a
 * 20% slowdown either way. Nothing here should be read as a performance
 * measurement of the product; it is a tripwire.
 *
 * Known and deliberately not gated: the core is mildly superlinear in the number
 * of people — roughly n^1.25 to 32, steeper past that (32 to 128 people costs
 * about 7x). At the scene sizes this runs on it is around 25us per frame against
 * a 10ms decide budget, so it is a fact worth recording rather than a problem
 * worth solving, and a gate tight enough to catch it would fail on noise.
 */

const FRAMES = 400;
const REPEATS = 7;

test('chi phí mỗi khung của lõi quyết định không tăng theo cấp số', () => {
  // Cố ý rộng. Đo được ~25-37us/khung với 16 người; trần này bắt được mức chậm
  // đi hơn mười lần, và không kết luận gì về mức chậm 20%.
  const CEILING_US_PER_FRAME = 500;
  const ms = benchmarkDecisionCore({ people: 16, frames: FRAMES }, REPEATS);
  const perFrameUs = (ms / FRAMES) * 1000;
  assert.ok(
    perFrameUs < CEILING_US_PER_FRAME,
    `lõi quyết định tốn ${perFrameUs.toFixed(1)}us/khung, trần ${CEILING_US_PER_FRAME}us`,
  );
});

test('gấp bốn số người không được làm chi phí tăng theo bình phương', () => {
  // Đây mới là phép đo đáng tin trên máy dùng chung: nhiễu tác động lên cả hai
  // phép đo nên gần như triệt tiêu trong tỉ lệ.
  //
  // Trần được đặt từ bằng chứng, không phải từ cảm tính. Đo trên máy này:
  //   mã hiện tại                              4.67-5.25x
  //   cùng mã, bọc thêm một vòng lặp per-person
  //   quanh evaluateFrame (đúng dạng O(n^2)
  //   hay gặp nhất)                            17.24x
  // Trần 8x nằm giữa hai vùng đó, cách mỗi bên một khoảng đủ rộng để nhiễu
  // không đẩy qua. Một cổng chặn chưa từng được thử xem có bắt được gì không
  // thì chỉ là một bài test luôn xanh.
  const MAX_RATIO = 8;
  const small = benchmarkDecisionCore({ people: 8, frames: FRAMES }, REPEATS);
  const large = benchmarkDecisionCore({ people: 32, frames: FRAMES }, REPEATS);
  const ratio = large / small;
  assert.ok(
    ratio < MAX_RATIO,
    `gấp 4 lần số người làm chi phí tăng ${ratio.toFixed(2)}x, trần ${MAX_RATIO}x`,
  );
});

test('tải benchmark là tất định, nếu không thì nó không đo được gì', () => {
  // Một benchmark có đầu vào trôi nổi không phân biệt được máy chậm với thuật
  // toán chậm.
  const first = benchmarkFrame({ people: 8, frames: 10 }, 3);
  const second = benchmarkFrame({ people: 8, frames: 10 }, 3);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, benchmarkFrame({ people: 8, frames: 10 }, 4));
});

test('tải benchmark không phải là những người giống hệt nhau', () => {
  // Nếu mọi người đều giống nhau, một chỗ tra cứu bị gộp về một phần tử vẫn sẽ
  // trông như đang scale đúng.
  const frame = benchmarkFrame({ people: 16, frames: 1 }, 5);
  assert.equal(frame.people.length, 16);
  assert.equal(new Set(frame.people.map((person) => person.trackId)).size, 16);
  assert.ok(new Set(frame.people.map((person) => person.posture)).size > 1);
  assert.ok(new Set(frame.people.map((person) => person.postureAgreement)).size > 1);
  assert.ok(frame.phones.length > 0 && frame.knives.length > 0);
});

test('số người tăng thì tải cũng tăng theo, không im lặng bão hoà', () => {
  const small = benchmarkFrame({ people: 8, frames: 1 }, 0);
  const large = benchmarkFrame({ people: 32, frames: 1 }, 0);
  assert.equal(large.people.length / small.people.length, 4);
  assert.ok(large.phones.length > small.phones.length);
  assert.ok(large.knives.length > small.knives.length);
});
