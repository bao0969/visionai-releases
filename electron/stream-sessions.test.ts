import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, test } from 'node:test';
import {
  activeSessionId,
  activeStreamIds,
  startStreamSession,
  stopAllStreamSessions,
  stopStreamSession,
  type StreamProcess,
} from './stream-sessions.ts';

/** Stands in for a spawned FFmpeg. Only the surface startStream() touches is
 * implemented, so the test can make a child die whenever the scenario needs it
 * to without an FFmpeg binary or a real camera. */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  kill(_signal?: string) {
    this.killed = true;
    return true;
  }
  asProcess() {
    return this as unknown as StreamProcess;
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
