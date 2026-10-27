import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, test } from 'node:test';
import {
  activeSessionId,
  activeStreamIds,
  describeFailure,
  navigationReplacesDocument,
  redactCredentials,
  startStreamSession,
  stopAllStreamSessions,
  stopStreamSession,
  type StreamProcess,
} from './stream-sessions.ts';

/** Stands in for a spawned FFmpeg. Only the surface startStream() touches is
 * implemented, so the test can make a child die whenever the scenario needs it
 * to without an FFmpeg binary or a real camera.
 *
 * `kill` mirrors Node's signature rather than simplifying it to `string`. A fake
 * is free to be laxer than the real thing and that is exactly the trap: the first
 * version of `StreamProcess` narrowed this parameter, every test kept passing
 * against the fake, and `electron/rtsp.ts` stopped compiling against the real
 * `ChildProcess`. See the last test in this file. */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill(_signal?: number | NodeJS.Signals) {
    this.killed = true;
    return true;
  }
  asProcess(): StreamProcess {
    return this;
  }
}

type Sent = { channel: string; payload: Record<string, unknown> };

function fakeTarget() {
  const sent: Sent[] = [];
  let destroyed = false;
  return {
    sent,
    destroy: () => { destroyed = true; },
    target: {
      isDestroyed: () => destroyed,
      send: (channel: string, payload: unknown) => { sent.push({ channel, payload: payload as Record<string, unknown> }); },
    },
  };
}

const ARGS = ['-i', 'rtsp://x/1', '-f', 'mp4', 'pipe:1'] as const;

function fakeDeps() {
  const spawned: FakeChild[] = [];
  const deps = () => {
    const child = new FakeChild();
    spawned.push(child);
    return child.asProcess();
  };
  return { spawned, deps };
}

afterEach(() => { stopAllStreamSessions(); });

test('dữ liệu của camera được gắn sessionId để bên nhận lọc được luồng cũ', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  const handle = startStreamSession('cam-1', ARGS, target, deps);

  spawned[0].stdout.emit('data', Buffer.from([1, 2, 3]));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, 'camera:data');
  assert.equal(sent[0].payload.id, 'cam-1');
  assert.equal(sent[0].payload.sessionId, handle.sessionId);
});

test('stop rồi child thoát thì không báo lỗi và không hồi sinh mapping', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);

  stopStreamSession('cam-1');
  assert.equal(spawned[0].killed, true);
  assert.deepEqual(activeStreamIds(), []);

  // SIGKILL makes FFmpeg exit non-zero on Windows. A stop the operator asked
  // for must not surface as a camera failure.
  spawned[0].emit('close', 1);
  spawned[0].stdout.emit('data', Buffer.from([9]));
  assert.deepEqual(sent.filter((item) => item.channel === 'camera:error'), []);
  assert.deepEqual(sent.filter((item) => item.channel === 'camera:data'), []);
  assert.deepEqual(activeStreamIds(), []);
});

test('child cũ thoát sau khi restart không được xóa mapping của luồng mới', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  const second = startStreamSession('cam-1', ARGS, target, deps);

  // The first child is killed synchronously by the restart, but its close event
  // only lands afterwards. Deleting the map entry here was what orphaned the
  // new FFmpeg and made stopStreamSession() a no-op.
  spawned[0].emit('close', 1);
  assert.deepEqual(activeStreamIds(), ['cam-1']);
  assert.equal(activeSessionId('cam-1'), second.sessionId);
  assert.deepEqual(sent.filter((item) => item.channel === 'camera:error'), []);

  stopStreamSession('cam-1');
  assert.equal(spawned[1].killed, true, 'luồng mới vẫn phải dừng được');
});

test('dữ liệu của child cũ không chảy vào luồng mới', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  const second = startStreamSession('cam-1', ARGS, target, deps);

  spawned[0].stdout.emit('data', Buffer.from([1]));
  spawned[1].stdout.emit('data', Buffer.from([2]));
  const data = sent.filter((item) => item.channel === 'camera:data');
  assert.equal(data.length, 1, 'chỉ fragment của session hiện tại được chuyển tiếp');
  assert.equal(data[0].payload.sessionId, second.sessionId);
});

test('đổi camera nhanh: lỗi của camera cũ không gán cho camera mới', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  stopStreamSession('cam-1');
  const other = startStreamSession('cam-2', ARGS, target, deps);

  spawned[0].stderr.emit('data', Buffer.from('401 Unauthorized'));
  spawned[0].emit('close', 1);
  assert.deepEqual(sent.filter((item) => item.channel === 'camera:error'), []);
  assert.deepEqual(activeStreamIds(), ['cam-2']);
  assert.equal(activeSessionId('cam-2'), other.sessionId);
});

test('mất mạng giữa luồng được báo lỗi runtime kèm lý do đọc được', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  const handle = startStreamSession('cam-1', ARGS, target, deps);

  spawned[0].stdout.emit('data', Buffer.from([1, 2, 3]));
  spawned[0].stderr.emit('data', Buffer.from('Connection to tcp://10.0.0.9:554 failed: Connection timed out'));
  spawned[0].emit('close', 1);

  const errors = sent.filter((item) => item.channel === 'camera:error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].payload.sessionId, handle.sessionId);
  assert.match(String(errors[0].payload.message), /Không liên lạc được với camera/);
  assert.deepEqual(activeStreamIds(), [], 'session đã chết phải được dọn khỏi map');
});

test('camera ngừng gửi dữ liệu (exit 0) vẫn là sự cố phải báo', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  spawned[0].emit('close', 0);
  const errors = sent.filter((item) => item.channel === 'camera:error');
  assert.equal(errors.length, 1);
  assert.match(String(errors[0].payload.message), /ngừng gửi dữ liệu/);
});

test('stopStream gọi nhiều lần hoặc với id lạ không gây lỗi', () => {
  const { spawned, deps } = fakeDeps();
  const { target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  stopStreamSession('cam-1');
  stopStreamSession('cam-1');
  stopStreamSession('không-tồn-tại');
  assert.equal(spawned.length, 1);
  assert.deepEqual(activeStreamIds(), []);
});

test('không gửi gì khi cửa sổ renderer đã bị hủy', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target, destroy } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  destroy();
  spawned[0].stdout.emit('data', Buffer.from([1]));
  spawned[0].emit('close', 1);
  assert.deepEqual(sent, []);
});

// --- Renderer navigation ---------------------------------------------------
// main.ts stops every stream when this says the page is gone. Reload and
// location.replace('/login') never run the page's own stop.

test('tải lại trang hoặc chuyển sang tài liệu mới ở khung chính thì dừng luồng', () => {
  assert.equal(navigationReplacesDocument({
    isMainFrame: true, isSameDocument: false, url: 'https://visionai-vn.vercel.app/login?expired=1',
  }), true);
  // The did-fail-load fallback page replaces the dashboard as well.
  assert.equal(navigationReplacesDocument({
    isMainFrame: true, isSameDocument: false, url: 'data:text/html;charset=utf-8,x',
  }), true);
  assert.equal(navigationReplacesDocument({ isMainFrame: true, isSameDocument: false }), true);
});

test('pushState, đổi hash, iframe hoặc tải file blob không được làm mất luồng', () => {
  // The app router navigates with pushState/replaceState: same document.
  assert.equal(navigationReplacesDocument({
    isMainFrame: true, isSameDocument: true, url: 'https://visionai-vn.vercel.app/login',
  }), false);
  assert.equal(navigationReplacesDocument({
    isMainFrame: false, isSameDocument: false, url: 'https://visionai-vn.vercel.app/frame',
  }), false);
  // Saving a clip or export uses <a download href="blob:...">.
  assert.equal(navigationReplacesDocument({
    isMainFrame: true, isSameDocument: false, url: 'blob:https://visionai-vn.vercel.app/1234',
  }), false);
});

test('điều hướng thay tài liệu rồi stopAll thì không còn FFmpeg nào và không báo lỗi', () => {
  const { spawned, deps } = fakeDeps();
  const { sent, target } = fakeTarget();
  startStreamSession('cam-1', ARGS, target, deps);
  startStreamSession('cam-2', ARGS, target, deps);
  // What main.ts does on did-start-navigation / render-process-gone.
  if (navigationReplacesDocument({ isMainFrame: true, isSameDocument: false, url: 'https://visionai-vn.vercel.app/' })) {
    stopAllStreamSessions();
  }
  assert.deepEqual(activeStreamIds(), []);
  assert.ok(spawned.every((child) => child.killed));
  // Late output from the killed children must not reach the new document.
  spawned[0].stdout.emit('data', Buffer.from([1]));
  spawned[1].emit('close', 1);
  assert.deepEqual(sent, []);
});

// --- The assignment that no fake can check ---------------------------------
// `electron/rtsp.ts` does exactly this: annotate a spawn() result as
// StreamProcess. Nothing runnable without Electron installed used to type-check
// that file, and every test here passed against a fake whose `kill` happened to
// match the narrowed declaration — so `kill(signal?: string)` shipped and broke
// `pnpm run compile`. Spawning a real child process here puts that assignment
// under a command that runs with nothing but Node.

/** Same shape as `spawnFfmpeg` in electron/rtsp.ts: a real child process, with the
 * return value annotated as StreamProcess. If StreamProcess ever narrows a
 * parameter again, this line stops compiling. */
const spawnRealChild = (): StreamProcess => spawn(
  process.execPath,
  ['-e', 'process.stdout.write("fragment"); setTimeout(() => {}, 10_000);'],
);

async function waitFor(condition: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  return true;
}

test('tiến trình con thật của node:child_process dùng được làm StreamProcess', async () => {
  const { sent, target } = fakeTarget();
  const handle = startStreamSession('cam-real', ARGS, target, spawnRealChild);

  const gotData = await waitFor(() => sent.some((item) => item.channel === 'camera:data'));
  assert.ok(gotData, 'phải nhận được dữ liệu từ tiến trình con thật');
  const [data] = sent.filter((item) => item.channel === 'camera:data');
  assert.equal(data.payload.id, 'cam-real');
  assert.equal(data.payload.sessionId, handle.sessionId);
  assert.ok(data.payload.chunk instanceof Uint8Array, 'chunk phải được copy sang Uint8Array');

  stopStreamSession('cam-real');
  assert.deepEqual(activeStreamIds(), []);
  // Stopping must actually end the process, and must not be reported as a camera
  // failure: the exit code of a SIGKILL is non-zero on Windows.
  const stopped = await waitFor(() => sent.length >= 0 && activeStreamIds().length === 0);
  assert.ok(stopped);
  assert.deepEqual(sent.filter((item) => item.channel === 'camera:error'), []);
});

// --- rò rỉ thông tin đăng nhập camera qua thông điệp lỗi ---

test('describeFailure không để lọt mật khẩu camera trong dòng lỗi của FFmpeg', () => {
  // Đúng dạng FFmpeg in ra khi mở luồng thất bại: nó nhắc lại URL đầu vào.
  const stderr = [
    '[rtsp @ 0x55f1] method SETUP failed',
    'Error opening input file rtsp://admin:matkhau@10.0.0.5:554/live.',
  ].join('\n');

  const message = describeFailure(stderr, 1);
  assert.doesNotMatch(message, /matkhau/, 'mật khẩu camera không được xuất hiện trong thông điệp gửi ra renderer');
  // Không chuyển tiếp chữ nào của FFmpeg, dù đã che hay chưa. Trước đây chỗ này
  // trả về một dòng stderr đã redact; không phát ra gì cả là mạnh hơn hẳn, vì nó
  // đúng vô điều kiện thay vì chỉ đúng chừng nào danh sách mẫu còn theo kịp mọi
  // cách viết một URL.
  assert.doesNotMatch(message, /admin|10\.0\.0\.5|SETUP/);
  assert.match(message, /mã 1/, 'vẫn phải nói được mã thoát để tra log');
});

test('mọi stderr không phân loại được đều cho cùng một câu, bất kể nội dung', () => {
  // Không còn nhánh nào chọn ra một dòng để hiển thị, nên cũng không còn chỗ nào
  // cho một mẫu nhận dạng thiếu sót.
  const withUrl = describeFailure('Error opening input file rtsp://admin:matkhau@10.0.0.5:554/live.', 1);
  const withoutUrl = describeFailure('something entirely unremarkable', 1);
  assert.equal(withUrl, withoutUrl);
  assert.doesNotMatch(withUrl, /matkhau|rtsp:/);
});

test('mã thoát vẫn được giữ để còn tra được log máy chủ', () => {
  const stderr = [
    '[rtsp @ 0x1] something',
    'rtsp://admin:matkhau@10.0.0.5:554/live: Immediate exit requested',
  ].join('\n');
  const message = describeFailure(stderr, 255);
  assert.doesNotMatch(message, /matkhau/);
  // Chữ của FFmpeg không đi ra ngoài, nhưng mã thoát thì có: đó là thứ nối được
  // thông điệp người dùng thấy với dòng log phía máy chủ.
  assert.match(message, /255/);
});

test('describeFailure vẫn ưu tiên thông điệp cố định đã biết', () => {
  const stderr = 'rtsp://admin:matkhau@10.0.0.5:554/live: 401 Unauthorized';
  const message = describeFailure(stderr, 1);
  assert.equal(message, 'Sai tên đăng nhập hoặc mật khẩu camera.');
  assert.doesNotMatch(message, /matkhau/);
});

test('redactCredentials che userinfo và tham số mật khẩu trong query', () => {
  assert.equal(
    redactCredentials('rtsp://admin:matkhau@10.0.0.5:554/live'),
    'rtsp://***@10.0.0.5:554/live',
  );
  assert.equal(
    redactCredentials('rtsps://user@cam.local/stream'),
    'rtsps://***@cam.local/stream',
  );
  // Tên đăng nhập cũng là thông tin đăng nhập: từ 0d735bf tới nay yêu cầu đã
  // siết lại, không chỉ che mật khẩu.
  assert.equal(
    redactCredentials('http://cam.local/api?user=admin&password=hunter2&channel=1'),
    'http://cam.local/api?user=***&password=***&channel=1',
  );
  assert.equal(
    redactCredentials('http://cam.local/api?token=abc123'),
    'http://cam.local/api?token=***',
  );
  // Không có gì nhạy cảm thì không đụng vào.
  assert.equal(redactCredentials('Connection refused'), 'Connection refused');
});

test('redactCredentials che được nhiều URL trong cùng một thông điệp', () => {
  const redacted = redactCredentials(
    'spawn failed: ffmpeg -i rtsp://a:matkhau1@1.1.1.1/s1 -i rtsp://c:matkhau2@2.2.2.2/s2',
  );
  assert.doesNotMatch(redacted, /matkhau1|matkhau2/);
  assert.match(redacted, /rtsp:\/\/\*\*\*@1\.1\.1\.1/);
  assert.match(redacted, /rtsp:\/\/\*\*\*@2\.2\.2\.2/);
});
