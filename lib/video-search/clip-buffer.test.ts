import assert from 'node:assert/strict';
import test from 'node:test';
import { boundClipStore, createClipBuffer, type ClipFragment } from './clip-buffer.ts';

const INIT = Uint8Array.from([0xff, 0x00, 0xff, 0x00]);
const OTHER_INIT = Uint8Array.from([0x01, 0x02, 0x03, 0x04]);

function fragment(timestampMs: number, keyframe = false, size = 100): ClipFragment {
  return { bytes: new Uint8Array(size).fill(timestampMs % 256), timestampMs, keyframe };
}

function primed(options = {}) {
  const buffer = createClipBuffer(options);
  buffer.setInitSegment(INIT);
  return buffer;
}

test('clip luôn bắt đầu bằng init segment rồi mới tới các fragment', () => {
  const buffer = primed();
  buffer.push(fragment(0, true));
  buffer.push(fragment(1_000));

  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.parts.length, 3);
  assert.deepEqual(clip.parts[0], INIT, 'thiếu init segment thì file không mở được');
  assert.equal(clip.startMs, 0);
  assert.equal(clip.endMs, 1_000);
  assert.equal(clip.byteLength, INIT.byteLength + 200);
});

test('không có init segment thì không dựng được clip', () => {
  const buffer = createClipBuffer();
  buffer.push(fragment(0, true));
  assert.equal(buffer.clip(), null, 'fragment không có init segment là byte không ai mở được');
});

test('clip không bao giờ bắt đầu giữa GOP', () => {
  const buffer = primed();
  buffer.push(fragment(0));
  buffer.push(fragment(500));
  assert.equal(buffer.clip(), null, 'chưa có keyframe nào thì chưa có clip');

  buffer.push(fragment(1_000, true));
  buffer.push(fragment(1_500));
  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.startMs, 1_000, 'phải bỏ phần trước keyframe');
  assert.equal(clip.parts.length, 3);
});

test('bị chặn theo byte, bỏ phần cũ trước', () => {
  const buffer = primed({ maxBytes: 250, maxDurationMs: 60_000 });
  buffer.push(fragment(0, true, 100));
  buffer.push(fragment(1_000, true, 100));
  buffer.push(fragment(2_000, true, 100));

  assert.ok(buffer.byteLength() <= 250, `giữ ${buffer.byteLength()} byte, vượt trần`);
  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.startMs, 1_000, 'fragment cũ nhất phải bị bỏ trước');
});

test('bị chặn theo thời lượng, không phụ thuộc dung lượng', () => {
  const buffer = primed({ maxBytes: 10_000_000, maxDurationMs: 3_000 });
  for (let second = 0; second <= 10; second += 1) {
    buffer.push(fragment(second * 1_000, true, 10));
  }
  assert.ok(buffer.durationMs() <= 3_000, `giữ ${buffer.durationMs()}ms, vượt trần`);
  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.endMs, 10_000, 'phần mới nhất phải còn');
});

test('fragment vừa tới không bao giờ bị bỏ, kể cả khi nó lớn hơn cả trần', () => {
  const buffer = primed({ maxBytes: 50 });
  buffer.push(fragment(0, true, 40));
  buffer.push(fragment(1_000, true, 5_000));
  // Cảnh báo sắp được dựng chính từ khoảnh khắc này; một bộ đệm vứt đi thứ vừa
  // nhận thì không còn gì để đưa ra.
  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.endMs, 1_000);
});

test('đổi init segment thì bỏ các fragment của luồng cũ', () => {
  const buffer = primed();
  buffer.push(fragment(0, true));
  buffer.push(fragment(1_000));

  buffer.setInitSegment(OTHER_INIT);
  assert.equal(buffer.clip(), null, 'fragment của luồng cũ không ghép được với init mới');
  assert.equal(buffer.byteLength(), 0);

  buffer.push(fragment(2_000, true));
  const clip = buffer.clip();
  assert.ok(clip);
  assert.deepEqual(clip.parts[0], OTHER_INIT);
});

test('đặt lại đúng init segment cũ thì không mất gì', () => {
  const buffer = primed();
  buffer.push(fragment(0, true));
  buffer.setInitSegment(Uint8Array.from(INIT));
  const clip = buffer.clip();
  assert.ok(clip, 'kết nối lại cùng một luồng không được xoá bằng chứng đang giữ');
  assert.equal(clip.startMs, 0);
});

test('fragment tới muộn không đúng thứ tự bị bỏ qua', () => {
  const buffer = primed();
  buffer.push(fragment(0, true));
  buffer.push(fragment(2_000));
  // Fragment lùi thời gian so với cái mới nhất.
  buffer.push(fragment(1_000));

  const clip = buffer.clip();
  assert.ok(clip);
  assert.equal(clip.parts.length, 3, 'chỉ giữ hai fragment đúng thứ tự');
  assert.equal(clip.endMs, 2_000);
});

test('clipAround cắt đúng cửa sổ quanh thời điểm cảnh báo', () => {
  const buffer = primed({ maxDurationMs: 60_000 });
  for (let second = 0; second <= 10; second += 1) {
    buffer.push(fragment(second * 1_000, second % 2 === 0));
  }

  const clip = buffer.clipAround(8_000, 4_000);
  assert.ok(clip);
  assert.equal(clip.startMs, 4_000, 'đúng keyframe ở đầu cửa sổ thì bắt đầu tại đó');
  assert.equal(clip.endMs, 8_000, 'không lấy phần sau thời điểm cảnh báo');
});

test('clipAround lùi về keyframe ngay trước cửa sổ thay vì lọc mất nó', () => {
  const buffer = primed({ maxDurationMs: 60_000 });
  buffer.push(fragment(0, true));
  buffer.push(fragment(1_000));
  buffer.push(fragment(3_000, true));
  buffer.push(fragment(4_000));
  buffer.push(fragment(5_000));
  buffer.push(fragment(6_000, true));

  // Cửa sổ yêu cầu bắt đầu ở 4s, nhưng GOP chứa 4s thực tế mở ở keyframe 3s.
  const clip = buffer.clipAround(6_000, 2_000);
  assert.ok(clip);
  assert.equal(clip.startMs, 3_000);
  assert.equal(clip.endMs, 6_000);
});

test('clipAround dùng keyframe đầu tiên sau cửa sổ nếu đầu buffer đã mất GOP trước', () => {
  const buffer = primed({ maxDurationMs: 60_000 });
  buffer.push(fragment(5_000));
  buffer.push(fragment(6_000));
  buffer.push(fragment(7_000, true));
  buffer.push(fragment(8_000));

  const clip = buffer.clipAround(8_000, 3_000);
  assert.ok(clip);
  assert.equal(clip.startMs, 7_000, 'không được bắt đầu bằng fragment không tự giải mã được');
});

test('clipAround trả null khi không giữ được keyframe nào trước cảnh báo', () => {
  const buffer = primed({ maxDurationMs: 60_000 });
  buffer.push(fragment(5_000));
  buffer.push(fragment(6_000));
  assert.equal(buffer.clipAround(6_000, 1_000), null);
});

test('clear xoá cả init segment lẫn fragment', () => {
  const buffer = primed();
  buffer.push(fragment(0, true));
  buffer.clear();
  assert.equal(buffer.clip(), null);
  assert.equal(buffer.byteLength(), 0);
  assert.equal(buffer.durationMs(), 0);
});

test('chạy dài không làm bộ đệm phình ra', () => {
  const buffer = primed({ maxBytes: 64 * 1024, maxDurationMs: 10_000 });
  // Một ca trực: 30 phút fragment ở 10 khung/giây.
  for (let index = 0; index < 18_000; index += 1) {
    buffer.push(fragment(index * 100, index % 20 === 0, 512));
  }
  assert.ok(buffer.byteLength() <= 64 * 1024, `phình lên ${buffer.byteLength()} byte`);
  assert.ok(buffer.durationMs() <= 10_000, `phình lên ${buffer.durationMs()}ms`);
  assert.ok(buffer.clip(), 'vẫn phải dựng được clip sau khi chạy dài');
});

// --- giới hạn kho clip giữ lại cho người vận hành xem ---

function stored(id: string, byteLength: number): { id: string; clip: ReturnType<typeof clipOf> } {
  return { id, clip: clipOf(byteLength) };
}

function clipOf(byteLength: number) {
  return { parts: [new Uint8Array(1)], startMs: 0, endMs: 1_000, byteLength };
}

test('kho clip bị chặn theo cả số lượng lẫn dung lượng', () => {
  const entries = [stored('a', 10), stored('b', 10), stored('c', 10), stored('d', 10)];
  assert.deepEqual(
    boundClipStore(entries, { maxEntries: 2, maxBytes: 1_000 }).map((entry) => entry.id),
    ['a', 'b'],
  );
  // Đếm số lượng thôi thì không chặn được gì: mỗi clip một kích cỡ khác nhau.
  assert.deepEqual(
    boundClipStore(entries, { maxEntries: 10, maxBytes: 25 }).map((entry) => entry.id),
    ['a', 'b'],
  );
});

test('clip mới nhất luôn được giữ, kể cả khi một mình nó đã vượt trần', () => {
  const entries = [stored('mới', 5_000), stored('cũ', 10)];
  // Cảnh báo người vận hành đang nhìn chính là cái vừa cắt; không được vứt nó đi
  // để lấy chỗ cho cái cũ hơn.
  assert.deepEqual(
    boundClipStore(entries, { maxEntries: 5, maxBytes: 100 }).map((entry) => entry.id),
    ['mới'],
  );
});

test('kho rỗng vẫn trả về rỗng', () => {
  assert.deepEqual(boundClipStore([], { maxEntries: 5, maxBytes: 100 }), []);
});
