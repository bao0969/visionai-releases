import assert from 'node:assert/strict';
import test from 'node:test';
import {
  openRtspStream,
  type MediaElementLike,
  type MediaSourceLike,
  type RtspBridgeLike,
  type RtspDataMessage,
  type RtspEnvironment,
  type RtspErrorMessage,
  type RtspRuntimeFailure,
  type RtspStreamState,
  type SourceBufferLike,
} from './rtsp-stream.ts';

/** Real bytes from an FFmpeg init segment, so openBuffer() takes the same path
 * it does in production instead of a hand-rolled shortcut. */
const AVCC = Uint8Array.from(Buffer.from('0000002f617663430142c01effe100186742c01e', 'hex'));

class FakeSourceBuffer implements SourceBufferLike {
  mode = '';
  updating = false;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  appended: number[] = [];
  removals: Array<[number, number]> = [];
  appendThrows: string | null = null;
  private listeners = new Map<string, Array<() => void>>();

  appendBuffer(data: ArrayBuffer) {
    if (this.appendThrows) throw new Error(this.appendThrows);
    this.appended.push(data.byteLength);
    this.updating = true;
  }
  remove(start: number, end: number) { this.removals.push([start, end]); }
  addEventListener(type: 'updateend' | 'error', listener: () => void) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }
  /** Completes the in-flight append, which is what lets the next one start. */
  finishAppend() {
    this.updating = false;
    for (const listener of this.listeners.get('updateend') ?? []) listener();
  }
  raiseError() {
    for (const listener of this.listeners.get('error') ?? []) listener();
  }
}

class FakeMediaSource implements MediaSourceLike {
  readyState: 'closed' | 'open' | 'ended' = 'closed';
  buffers: FakeSourceBuffer[] = [];
  addSourceBufferThrows: string | null = null;
  private open: Array<() => void> = [];

  addSourceBuffer() {
    if (this.addSourceBufferThrows) throw new Error(this.addSourceBufferThrows);
    const buffer = new FakeSourceBuffer();
    this.buffers.push(buffer);
    return buffer;
  }
  addEventListener(_type: 'sourceopen', listener: () => void) { this.open.push(listener); }
  fireSourceOpen() {
    this.readyState = 'open';
    const listeners = this.open;
    this.open = [];
    for (const listener of listeners) listener();
  }
}

class FakeVideo implements MediaElementLike {
  currentTime = 0;
  srcObject: unknown = {};
  src = '';
  private listeners = new Map<string, Array<() => void>>();
  addEventListener(type: string, listener: () => void) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
  }
  emit(type: string) { for (const listener of [...(this.listeners.get(type) ?? [])]) listener(); }
}

type Harness = ReturnType<typeof harness>;

function harness(overrides: { startResult?: () => Promise<{ ok: boolean; sessionId?: string; error?: string }> } = {}) {
  const dataListeners: Array<(message: RtspDataMessage) => void> = [];
  const errorListeners: Array<(message: RtspErrorMessage) => void> = [];
  const sources: FakeMediaSource[] = [];
  const timers = new Map<number, { run: () => void; at: number }>();
  const stopCalls: string[] = [];
  const revoked: string[] = [];
  let clock = 1_000;
  let timerId = 0;
  let sessionCounter = 0;
  let unsupported: string | null = null;

  const bridge: RtspBridgeLike = {
    startCamera: overrides.startResult ?? (async () => {
      sessionCounter += 1;
      return { ok: true, sessionId: `s${sessionCounter}` };
    }),
    stopCamera: async (id) => { stopCalls.push(id); },
    onCameraData: (listener) => {
      dataListeners.push(listener);
      return () => { dataListeners.splice(dataListeners.indexOf(listener), 1); };
    },
    onCameraError: (listener) => {
      errorListeners.push(listener);
      return () => { errorListeners.splice(errorListeners.indexOf(listener), 1); };
    },
  };

  const env: RtspEnvironment = {
    bridge,
    createMediaSource: () => {
      const mediaSource = new FakeMediaSource();
      sources.push(mediaSource);
      const url = `blob:source-${sources.length}`;
      return { mediaSource, url, revoke: () => { revoked.push(url); } };
    },
    isTypeSupported: (mime) => unsupported === null || !mime.includes(unsupported),
    now: () => clock,
    setTimeout: (callback, ms) => {
      timerId += 1;
      timers.set(timerId, { run: callback, at: clock + ms });
      return timerId;
    },
    clearTimeout: (handle) => { timers.delete(handle); },
  };

  return {
    env,
    sources,
    stopCalls,
    revoked,
    dataListenerCount: () => dataListeners.length,
    latest: () => sources[sources.length - 1],
    sendData: (sessionId: string, bytes: Uint8Array, id = 'cam-1') => {
      for (const listener of [...dataListeners]) listener({ id, sessionId, chunk: bytes });
    },
    sendError: (sessionId: string, message: string, id = 'cam-1') => {
      for (const listener of [...errorListeners]) listener({ id, sessionId, message });
    },
    advance: (ms: number) => {
      clock += ms;
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= clock) {
          timers.delete(handle);
          timer.run();
        }
      }
    },
    setUnsupported: (needle: string | null) => { unsupported = needle; },
    pendingTimers: () => timers.size,
  };
}

type Recorder = {
  ready: number;
  startupErrors: string[];
  runtime: RtspRuntimeFailure[];
  states: RtspStreamState[];
};

function openStream(bench: Harness, video: FakeVideo, options: Partial<Parameters<typeof openRtspStream>[0]> = {}) {
  const recorder: Recorder = { ready: 0, startupErrors: [], runtime: [], states: [] };
  const controller = openRtspStream({
    env: bench.env,
    cameraId: 'cam-1',
    video,
    readCodec: (data) => (data.length >= 20 ? 'avc1.42c01e' : null),
    onReady: () => { recorder.ready += 1; },
    onStartupError: (message) => { recorder.startupErrors.push(message); },
    onRuntimeError: (failure) => { recorder.runtime.push(failure); },
    onStateChange: (state) => { recorder.states.push(state); },
    ...options,
  });
  return { controller, recorder };
}

/** Drive a stream all the way to playing, the state every runtime-failure test
 * needs to start from. */
function playing(bench: Harness, video: FakeVideo, options: Partial<Parameters<typeof openRtspStream>[0]> = {}) {
  const opened = openStream(bench, video, options);
  bench.latest().fireSourceOpen();
  bench.sendData('s1', AVCC);
  video.emit('loadeddata');
  return opened;
}

test('luồng chạy được rồi mất mạng: lỗi runtime vẫn được báo sau khi đã resolve', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video);
  await Promise.resolve();

  assert.equal(recorder.ready, 1);
  assert.equal(controller.state(), 'playing');

  bench.sendError('s1', 'Không liên lạc được với camera.');
  assert.equal(recorder.runtime.length, 1, 'lỗi sau khi phát được không được im lặng bỏ qua');
  assert.equal(recorder.runtime[0].message, 'Không liên lạc được với camera.');
  assert.equal(recorder.runtime[0].willReconnect, true);
  assert.equal(controller.state(), 'reconnecting');
  assert.deepEqual(recorder.startupErrors, [], 'promise khởi động đã settle, không được reject lần hai');
});

test('MSE báo lỗi append thì thành lỗi runtime, không bị nuốt', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { recorder } = playing(bench, video);
  await Promise.resolve();

  bench.latest().buffers[0].raiseError();
  assert.equal(recorder.runtime.length, 1);
  assert.match(recorder.runtime[0].message, /Bộ đệm video báo lỗi/);
});

test('appendBuffer ném lỗi giữa luồng cũng phải báo ra ngoài', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { recorder } = playing(bench, video);
  await Promise.resolve();

  const buffer = bench.latest().buffers[0];
  buffer.finishAppend();
  buffer.appendThrows = 'Quota exceeded';
  bench.sendData('s1', new Uint8Array(32));
  assert.equal(recorder.runtime.length, 1);
  assert.match(recorder.runtime[0].message, /Quota exceeded/);
});

test('queue vượt giới hạn byte thì kết nối lại từ init segment, không bỏ fragment giữa luồng', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video, { maxQueueBytes: 4_096 });
  await Promise.resolve();

  const firstSource = bench.latest();
  // The first append is in flight (updating === true), so everything after it
  // piles up in the queue exactly as it does when the main thread is busy.
  bench.sendData('s1', new Uint8Array(3_000));
  bench.sendData('s1', new Uint8Array(3_000));

  assert.equal(recorder.runtime.length, 1);
  assert.match(recorder.runtime[0].message, /không theo kịp/i);
  assert.equal(controller.state(), 'reconnecting');
  assert.equal(controller.queuedBytes(), 0, 'hàng chờ phải được dọn sạch, không giữ fragment lẻ');

  // Reconnect builds a brand new MediaSource and waits for a fresh init segment
  // before opening a SourceBuffer again.
  bench.advance(600);
  assert.ok(bench.sources.length > 1, 'phải tạo MediaSource mới');
  assert.notEqual(bench.latest(), firstSource);
  assert.equal(bench.latest().buffers.length, 0, 'chưa có init segment thì chưa mở bộ đệm');
});

test('queue quá cũ cũng kích hoạt kết nối lại', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { recorder } = playing(bench, video, { maxQueueAgeMs: 1_000 });
  await Promise.resolve();

  bench.sendData('s1', new Uint8Array(16));
  bench.advance(1_500);
  bench.sendData('s1', new Uint8Array(16));
  assert.equal(recorder.runtime.length, 1);
  assert.match(recorder.runtime[0].message, /quá 1 giây|quá 1 gi/);
});

test('stop trong lúc đang start: promise settle một lần và không hồi sinh', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = openStream(bench, video);
  bench.latest().fireSourceOpen();

  await controller.stop();
  assert.equal(controller.state(), 'stopped');
  assert.equal(recorder.startupErrors.length, 1, 'bên gọi không được treo chờ mãi');
  assert.equal(recorder.ready, 0);

  // Late frames for the session we abandoned must not start playback.
  bench.sendData('s1', AVCC);
  video.emit('loadeddata');
  bench.advance(60_000);
  assert.equal(recorder.ready, 0, 'đã stop thì không được phát lại');
  assert.equal(controller.state(), 'stopped');
  assert.equal(bench.dataListenerCount(), 0, 'phải hủy đăng ký listener');
});

test('stop sau khi mất mạng thì lần kết nối lại đã hẹn không được chạy', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video);
  await Promise.resolve();

  bench.sendError('s1', 'mất tín hiệu');
  assert.equal(controller.state(), 'reconnecting');
  const sourcesBefore = bench.sources.length;

  await controller.stop();
  bench.advance(60_000);
  assert.equal(bench.sources.length, sourcesBefore, 'không được tạo thêm phiên sau khi stop');
  assert.equal(controller.state(), 'stopped');
  assert.equal(recorder.ready, 1);
});

test('dữ liệu của session cũ không được ghép vào session mới', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { recorder } = playing(bench, video);
  await Promise.resolve();
  const firstBuffer = bench.latest().buffers[0];
  const appendedBefore = firstBuffer.appended.length;

  bench.sendError('s1', 'mất tín hiệu');
  bench.advance(600);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendData('s2', AVCC);
  const secondBuffer = bench.latest().buffers[0];
  secondBuffer.finishAppend();

  // Stale bytes stamped with the dead session id.
  bench.sendData('s1', new Uint8Array(64));
  assert.equal(firstBuffer.appended.length, appendedBefore, 'bộ đệm cũ đã bị bỏ');
  assert.equal(secondBuffer.appended.length, 1, 'session mới chỉ nhận dữ liệu của chính nó');
  assert.equal(recorder.runtime.length, 1);
});

test('lỗi của session cũ không làm đứt session mới', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller } = playing(bench, video);
  await Promise.resolve();

  bench.sendError('s1', 'mất tín hiệu');
  bench.advance(600);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendData('s2', AVCC);
  video.emit('loadeddata');
  assert.equal(controller.state(), 'playing');

  bench.sendError('s1', 'lỗi cũ đến muộn');
  assert.equal(controller.state(), 'playing', 'lỗi của phiên đã chết không được hạ phiên đang chạy');
});

test('số lần kết nối lại là hữu hạn rồi dừng hẳn', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video, { reconnectDelaysMs: [100, 200] });
  await Promise.resolve();

  bench.sendError('s1', 'lần 1');
  bench.advance(150);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendError('s2', 'lần 2');
  bench.advance(250);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendError('s3', 'lần 3');

  assert.equal(recorder.runtime.length, 3);
  assert.deepEqual(recorder.runtime.map((item) => item.willReconnect), [true, true, false]);
  assert.equal(controller.state(), 'failed');
  const sourcesAtFailure = bench.sources.length;
  bench.advance(60_000);
  assert.equal(bench.sources.length, sourcesAtFailure);
});

test('phát lại thành công thì ngân sách kết nối lại được hoàn', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller } = playing(bench, video, { reconnectDelaysMs: [100, 200] });
  await Promise.resolve();

  bench.sendError('s1', 'blip');
  assert.equal(controller.reconnectAttempts(), 1);
  bench.advance(150);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendData('s2', AVCC);
  video.emit('loadeddata');
  assert.equal(controller.state(), 'playing');
  assert.equal(controller.reconnectAttempts(), 0, 'camera chập một lần không được tiêu hết ngân sách');
});

test('camera không trả hình trong thời gian chờ thì reject đúng một lần', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = openStream(bench, video, { startupTimeoutMs: 5_000 });
  bench.latest().fireSourceOpen();
  await Promise.resolve();

  bench.advance(5_100);
  assert.equal(recorder.startupErrors.length, 1);
  assert.match(recorder.startupErrors[0], /không trả về hình/);
  assert.equal(controller.state(), 'failed');
  assert.deepEqual(recorder.runtime, [], 'chưa từng phát được thì không phải lỗi runtime');
  assert.equal(bench.stopCalls.includes('cam-1'), true);
});

test('codec máy không giải mã được là lỗi khởi động, không phải vòng lặp kết nối lại', async () => {
  const bench = harness();
  bench.setUnsupported('avc1');
  const video = new FakeVideo();
  const { controller, recorder } = openStream(bench, video);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  bench.sendData('s1', AVCC);

  assert.equal(recorder.startupErrors.length, 1);
  assert.match(recorder.startupErrors[0], /chuyển mã/);
  assert.equal(controller.state(), 'failed');
});

test('startCamera trả lỗi thì reject và giải phóng object URL', async () => {
  const bench = harness({ startResult: async () => ({ ok: false, error: 'Sai mật khẩu camera.' }) });
  const video = new FakeVideo();
  const { recorder } = openStream(bench, video);
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(recorder.startupErrors, ['Sai mật khẩu camera.']);
  assert.deepEqual(bench.revoked, ['blob:source-1']);
});

test('dọn sạch timer sau khi stop', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller } = playing(bench, video);
  await Promise.resolve();
  await controller.stop();
  assert.equal(bench.pendingTimers(), 0);
});
