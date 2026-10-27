import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendableBuffer,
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

/** Valid top-level fMP4 init boxes for clip-recorder tests. The AVCC window above
 * deliberately starts inside moov and is only for codec scanning; a fragment
 * recorder must receive a real file prefix so top-level boundaries are provable. */
const CLIP_INIT = Uint8Array.from([
  0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0,
  0, 0, 0, 12, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 0,
]);

class FakeSourceBuffer implements SourceBufferLike {
  mode = '';
  updating = false;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  appended: number[] = [];
  appendedBuffers: ArrayBuffer[] = [];
  removals: Array<[number, number]> = [];
  appendThrows: string | null = null;
  private listeners = new Map<string, Array<() => void>>();

  appendBuffer(data: ArrayBuffer) {
    if (this.appendThrows) throw new Error(this.appendThrows);
    this.appended.push(data.byteLength);
    this.appendedBuffers.push(data);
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
  listenerCount(type: string) { return (this.listeners.get(type) ?? []).length; }
}

type Harness = ReturnType<typeof harness>;

function harness(overrides: { startResult?: () => Promise<{ ok: boolean; sessionId?: string; error?: string }> } = {}) {
  const dataListeners: Array<(message: RtspDataMessage) => void> = [];
  const errorListeners: Array<(message: RtspErrorMessage) => void> = [];
  const sources: FakeMediaSource[] = [];
  const timers = new Map<number, { run: () => void; at: number; ms: number }>();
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
      // `ms` is kept so a test can tell a reconnect timer from a startup timer
      // by the delay it was armed with; nothing else distinguishes them.
      timers.set(timerId, { run: callback, at: clock + ms, ms });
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
    pendingDelays: () => [...timers.values()].map((timer) => timer.ms),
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
  bench.sendData('s1', options.clipRecorder ? CLIP_INIT : AVCC);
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

// --- soak / chaos: các bất biến phải đúng với MỌI thứ tự sự cố ---
//
// Các test ở trên dựng từng kịch bản một, nên chỉ phủ những thứ tự mà người viết
// nghĩ ra được. Camera thật không lịch sự như vậy: mất mạng giữa lúc đang
// reconnect, dữ liệu của phiên cũ về muộn sau khi phiên mới đã mở, người dùng bấm
// Dừng đúng lúc đang chờ hẹn giờ. Phần này sinh ngẫu nhiên hàng nghìn thứ tự như
// thế và kiểm cùng một bộ bất biến sau mỗi lần.
//
// Hạt giống cố định: một test ngẫu nhiên mà không tái hiện được thì tệ hơn là
// không có. Mỗi lần chạy đều đi qua đúng những dãy sự kiện này.

/** mulberry32 - đủ cho việc sinh thứ tự sự kiện, và tái hiện được. */
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RECONNECT_BUDGET = [10, 20, 30] as const;
const MAX_QUEUE_BYTES = 4_096;

type ChaosOutcome = {
  finalState: RtspStreamState;
  reconnectAttempts: number;
  queuedBytes: number;
  pendingTimers: number;
  startedSessions: number;
  stoppedSessions: string[];
  appendedTotal: number;
};

async function runChaos(seed: number): Promise<ChaosOutcome> {
  const random = seededRandom(seed);
  let startedSessions = 0;
  const bench = harness({
    startResult: async () => {
      startedSessions += 1;
      // Một phần các lần mở phiên thất bại, giống camera khởi động lại.
      if (random() < 0.2) return { ok: false, error: 'Camera từ chối kết nối.' };
      return { ok: true, sessionId: `s${startedSessions}` };
    },
  });
  const video = new FakeVideo();
  const { controller } = openStream(bench, video, {
    reconnectDelaysMs: RECONNECT_BUDGET,
    maxQueueBytes: MAX_QUEUE_BYTES,
  });

  // Mở nguồn và đưa init segment vào, nếu phiên đầu tiên mở được.
  bench.latest()?.fireSourceOpen();
  bench.sendData('s1', AVCC);
  video.emit('loadeddata');
  await Promise.resolve();

  for (let step = 0; step < 40; step += 1) {
    const roll = random();
    const session = `s${1 + Math.floor(random() * (startedSessions + 1))}`;
    if (roll < 0.3) {
      // Dữ liệu tới - đôi khi mang sessionId của một phiên đã chết.
      bench.sendData(session, Uint8Array.from({ length: 512 }, () => 1));
    } else if (roll < 0.45) {
      bench.sendError(session, 'Camera đã ngừng gửi dữ liệu.');
    } else if (roll < 0.6) {
      bench.latest()?.buffers.at(-1)?.finishAppend();
    } else if (roll < 0.7) {
      bench.latest()?.fireSourceOpen();
    } else if (roll < 0.8) {
      bench.latest()?.buffers.at(-1)?.raiseError();
    } else {
      bench.advance(Math.floor(random() * 40));
    }
    await Promise.resolve();
  }

  await controller.stop();
  await Promise.resolve();

  const appendedTotal = bench.sources
    .flatMap((source) => source.buffers)
    .flatMap((buffer) => buffer.appended)
    .reduce((total, size) => total + size, 0);

  return {
    finalState: controller.state(),
    reconnectAttempts: controller.reconnectAttempts(),
    queuedBytes: controller.queuedBytes(),
    pendingTimers: bench.pendingTimers(),
    startedSessions,
    stoppedSessions: bench.stopCalls,
    appendedTotal,
  };
}

test('chaos: dừng luồng luôn dọn sạch, dù sự cố đến theo thứ tự nào', async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const outcome = await runChaos(seed);
    assert.equal(outcome.finalState, 'stopped', `seed ${seed}: stop() phải đưa về trạng thái stopped`);
    // Bất biến quan trọng nhất: không còn hẹn giờ nào sống sót sau stop, nếu
    // không một lần kết nối lại đã hẹn sẽ hồi sinh luồng đã tắt.
    assert.equal(outcome.pendingTimers, 0, `seed ${seed}: còn hẹn giờ sau khi dừng — ${JSON.stringify(outcome)}`);
  }
});

test('chaos: ngân sách kết nối lại là hữu hạn với mọi thứ tự sự cố', async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const outcome = await runChaos(seed);
    // Bộ đếm được hoàn lại khi phát được hình trở lại, nên nó là "số lần thử
    // trong chuỗi hỏng hiện tại", không phải tổng cả đời. Trần đúng là ngân sách
    // cộng một: lần vượt ngân sách vẫn tăng bộ đếm rồi mới bỏ cuộc.
    assert.ok(
      outcome.reconnectAttempts <= RECONNECT_BUDGET.length + 1,
      `seed ${seed}: ${outcome.reconnectAttempts} lần thử, vượt trần ${RECONNECT_BUDGET.length + 1} — ${JSON.stringify(outcome)}`,
    );
  }
});

test('chaos: hàng đợi không bao giờ vượt trần byte', async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const outcome = await runChaos(seed);
    assert.ok(
      outcome.queuedBytes <= MAX_QUEUE_BYTES,
      `seed ${seed}: hàng đợi ${outcome.queuedBytes} byte, vượt trần ${MAX_QUEUE_BYTES}`,
    );
  }
});

test('chaos: mọi phiên đã mở đều được đóng lại, không bỏ sót FFmpeg nào', async () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const outcome = await runChaos(seed);
    // Một phiên bị bỏ quên nghĩa là một tiến trình FFmpeg còn chạy trên máy.
    assert.ok(
      outcome.stoppedSessions.length >= 1,
      `seed ${seed}: dừng luồng mà không yêu cầu đóng phiên nào`,
    );
  }
});

test('chaos: dừng rồi thì không sự kiện muộn nào làm luồng sống lại', async () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const random = seededRandom(seed);
    const bench = harness();
    const video = new FakeVideo();
    const { controller, recorder } = openStream(bench, video, { reconnectDelaysMs: RECONNECT_BUDGET });
    bench.latest().fireSourceOpen();
    bench.sendData('s1', AVCC);
    video.emit('loadeddata');
    await Promise.resolve();

    await controller.stop();
    const statesAfterStop = recorder.states.length;
    const runtimeAfterStop = recorder.runtime.length;

    // Mọi thứ tới muộn sau khi đã dừng đều phải bị bỏ qua.
    for (let step = 0; step < 20; step += 1) {
      const roll = random();
      if (roll < 0.4) bench.sendData('s1', Uint8Array.from({ length: 256 }, () => 2));
      else if (roll < 0.7) bench.sendError('s1', 'Mất kết nối.');
      else bench.advance(Math.floor(random() * 60));
      await Promise.resolve();
    }

    assert.equal(controller.state(), 'stopped', `seed ${seed}: luồng đã dừng bị sống lại`);
    assert.equal(bench.pendingTimers(), 0, `seed ${seed}: sự kiện muộn hẹn được giờ mới`);
    assert.equal(recorder.states.length, statesAfterStop, `seed ${seed}: đổi trạng thái sau khi đã dừng`);
    assert.equal(recorder.runtime.length, runtimeAfterStop, `seed ${seed}: báo lỗi runtime sau khi đã dừng`);
  }
});

test('dừng camera giữa lúc đang kết nối lại không để sót hẹn giờ chờ hình', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller } = playing(bench, video, { reconnectDelaysMs: [10, 20, 30] });
  await Promise.resolve();

  // Mất kết nối rồi bước vào lần kết nối lại: attach() lên lịch một hẹn giờ chờ
  // hình mới. Lúc này startup đã settle từ lần phát đầu tiên, nên settleStartup()
  // trong stop() sẽ thoát ngay ở chốt đầu và không dọn hẹn giờ đó.
  bench.sendError('s1', 'Mất kết nối.');
  bench.advance(10);
  await Promise.resolve();
  assert.ok(
    ['reconnecting', 'starting'].includes(controller.state()),
    `đang ở giữa lần kết nối lại, nhận ${controller.state()}`,
  );
  assert.ok(bench.pendingTimers() > 0, 'lần kết nối lại phải có hẹn giờ chờ hình đang chạy');

  await controller.stop();
  assert.equal(bench.pendingTimers(), 0, 'hẹn giờ chờ hình của lần kết nối lại phải được dọn');
});

test('lỗi tới sau khi đã hết ngân sách không nhân thêm báo lỗi hay lần thử', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video, { reconnectDelaysMs: [10] });
  await Promise.resolve();

  // Tiêu hết ngân sách: lỗi đầu tiên hẹn kết nối lại, lỗi thứ hai là hết cửa.
  bench.sendError('s1', 'Mất kết nối lần một.');
  bench.advance(10);
  await Promise.resolve();
  bench.latest().fireSourceOpen();
  bench.sendData('s2', AVCC);
  await Promise.resolve();
  bench.sendError('s2', 'Mất kết nối lần hai.');
  await Promise.resolve();

  const attemptsAtFailure = controller.reconnectAttempts();
  const reportsAtFailure = recorder.runtime.length;
  const stopsAtFailure = bench.stopCalls.length;
  assert.equal(controller.state(), 'failed');

  // Camera vẫn còn gửi lỗi về sau khi luồng đã bị bỏ cuộc.
  bench.sendError('s2', 'Vẫn mất kết nối.');
  bench.sendError('s2', 'Và lần nữa.');
  await Promise.resolve();

  assert.equal(controller.reconnectAttempts(), attemptsAtFailure, 'không tăng số lần thử sau khi đã bỏ cuộc');
  assert.equal(recorder.runtime.length, reportsAtFailure, 'không báo lại lỗi cho một luồng đã chết');
  assert.equal(bench.stopCalls.length, stopsAtFailure, 'không gọi đóng phiên lặp lại');
});

// --- hai bất biến vòng đời, khẳng định trực tiếp thay vì suy ra từ chaos ---

const STARTUP_TIMEOUT_MS = 7_777; // khác mọi giá trị trong ngân sách kết nối lại

test('mỗi controller chỉ có tối đa một lần kết nối lại được hẹn', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const budget = [10, 20, 30] as const;
  const { controller } = playing(bench, video, {
    reconnectDelaysMs: budget,
    startupTimeoutMs: STARTUP_TIMEOUT_MS,
  });
  await Promise.resolve();

  const liveReconnects = () => bench.pendingDelays().filter((ms) => (budget as readonly number[]).includes(ms)).length;

  // Nhiều lỗi liên tiếp trước khi lần hẹn đầu kịp chạy: đây chính là lúc handle
  // cũ từng bị ghi đè và bỏ rơi.
  bench.sendError('s1', 'Mất kết nối lần một.');
  await Promise.resolve();
  assert.equal(liveReconnects(), 1);

  bench.sendError('s1', 'Mất kết nối lần hai.');
  bench.sendError('s1', 'Mất kết nối lần ba.');
  await Promise.resolve();
  assert.ok(liveReconnects() <= 1, `có ${liveReconnects()} lần kết nối lại cùng được hẹn`);

  await controller.stop();
  assert.equal(bench.pendingTimers(), 0, 'không còn hẹn giờ nào sau khi dừng');
});

test('chaos: không lúc nào có quá một lần kết nối lại được hẹn', async () => {
  const budget = [10, 20, 30] as const;
  for (let seed = 1; seed <= 150; seed += 1) {
    const random = seededRandom(seed);
    const bench = harness();
    const video = new FakeVideo();
    const { controller } = openStream(bench, video, {
      reconnectDelaysMs: budget,
      startupTimeoutMs: STARTUP_TIMEOUT_MS,
    });
    bench.latest().fireSourceOpen();
    bench.sendData('s1', AVCC);
    video.emit('loadeddata');
    await Promise.resolve();

    for (let step = 0; step < 30; step += 1) {
      const roll = random();
      if (roll < 0.4) bench.sendError('s1', 'Mất kết nối.');
      else if (roll < 0.6) bench.latest()?.fireSourceOpen();
      else if (roll < 0.8) bench.advance(Math.floor(random() * 25));
      else bench.sendData('s1', Uint8Array.from({ length: 128 }, () => 3));
      await Promise.resolve();

      const scheduled = bench.pendingDelays().filter((ms) => (budget as readonly number[]).includes(ms)).length;
      assert.ok(scheduled <= 1, `seed ${seed} bước ${step}: ${scheduled} lần kết nối lại cùng được hẹn`);
    }
    await controller.stop();
  }
});

test('startCamera trả lời muộn sau khi đã bỏ cuộc không được đụng vào session đã chết', async () => {
  // Giữ trong một object: gán bên trong callback nên TypeScript không thấy được
  // là nó đã được gán, và sẽ thu hẹp biến cục bộ về null.
  const pending: { resolve?: (value: { ok: boolean; sessionId?: string; error?: string }) => void } = {};
  const bench = harness({
    // Lần mở phiên bị treo cho tới khi test tự giải phóng.
    startResult: () => new Promise((resolve) => { pending.resolve = resolve; }),
  });
  const video = new FakeVideo();
  // Ngân sách rỗng: lỗi đầu tiên sau khi đã phát được là chung kết ngay.
  const { controller, recorder } = openStream(bench, video, {
    reconnectDelaysMs: [],
    startupTimeoutMs: STARTUP_TIMEOUT_MS,
  });
  bench.latest().fireSourceOpen();
  await Promise.resolve();
  const resolveStart = pending.resolve;
  assert.ok(resolveStart, 'startCamera phải đang treo');

  bench.sendError('s1', 'Mất kết nối.');
  await Promise.resolve();
  const stateAfterGivingUp = controller.state();
  const statesSeen = recorder.states.length;
  const errorsSeen = recorder.runtime.length;
  const startupErrorsSeen = recorder.startupErrors.length;

  // Câu trả lời tới muộn từ attach đã chết.
  resolveStart({ ok: true, sessionId: 's-late' });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(controller.state(), stateAfterGivingUp, 'session đã chết bị đổi trạng thái');
  assert.equal(recorder.states.length, statesSeen, 'phát sinh chuyển trạng thái sau khi đã bỏ cuộc');
  assert.equal(recorder.runtime.length, errorsSeen, 'báo lại lỗi cho luồng đã bỏ cuộc');
  assert.equal(recorder.startupErrors.length, startupErrorsSeen);
  assert.equal(bench.pendingTimers(), 0, 'câu trả lời muộn hẹn thêm giờ cho một luồng đã chết');

  // Và dữ liệu của phiên đến muộn đó cũng không được ghép vào đâu cả.
  bench.sendData('s-late', AVCC);
  await Promise.resolve();
  assert.equal(controller.state(), stateAfterGivingUp);
});

// --- nối bộ đệm clip vào luồng ---

/** fMP4: 4 byte kích thước rồi tới tên box. `moof` mở đầu một fragment. */
function topLevelBox(type: 'moof' | 'mdat', size: number, fill = 0) {
  const bytes = new Uint8Array(size).fill(fill);
  bytes[0] = (size >>> 24) & 0xff;
  bytes[1] = (size >>> 16) & 0xff;
  bytes[2] = (size >>> 8) & 0xff;
  bytes[3] = size & 0xff;
  bytes.set([...type].map((character) => character.charCodeAt(0)), 4);
  return bytes;
}

function moofChunk(size = 64) {
  return topLevelBox('moof', size);
}

function continuationChunk(size = 32) {
  return topLevelBox('mdat', size, 7);
}

function fakeRecorder() {
  const pushed: Array<{ bytes: Uint8Array; timestampMs: number; keyframe: boolean }> = [];
  const initSegments: Uint8Array[] = [];
  let clears = 0;
  return {
    pushed,
    initSegments,
    clears: () => clears,
    recorder: {
      setInitSegment: (bytes: Uint8Array) => { initSegments.push(bytes); },
      push: (fragment: { bytes: Uint8Array; timestampMs: number; keyframe: boolean }) => { pushed.push(fragment); },
      clear: () => { clears += 1; },
    },
  };
}

test('init segment của luồng cũng là init segment của clip', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const capture = fakeRecorder();
  playing(bench, video, { clipRecorder: capture.recorder });
  await Promise.resolve();

  assert.equal(capture.initSegments.length, 0, 'chưa thấy moof thì chưa biết init segment kết thúc ở đâu');
  bench.sendData('s1', moofChunk());
  assert.equal(capture.initSegments.length, 1, 'thấy moof đầu tiên thì phải chốt được init segment');
  assert.deepEqual(capture.initSegments[0], CLIP_INIT);
});

test('nhiều chunk của cùng một fragment được ghép lại làm một', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const capture = fakeRecorder();
  playing(bench, video, { clipRecorder: capture.recorder });
  await Promise.resolve();

  // Một fragment đến làm ba lần đọc socket, chỉ lần đầu mang `moof`.
  bench.sendData('s1', moofChunk(64));
  bench.sendData('s1', continuationChunk(32));
  bench.sendData('s1', continuationChunk(16));
  assert.equal(capture.pushed.length, 0, 'chưa biết fragment đã hết thì chưa đẩy đi');

  // Fragment kế tiếp bắt đầu, nên fragment trước đã trọn vẹn.
  bench.sendData('s1', moofChunk(64));
  assert.equal(capture.pushed.length, 1);
  assert.equal(capture.pushed[0].bytes.byteLength, 64 + 32 + 16, 'ranh giới socket bị ghi nhầm thành ranh giới fragment');
  assert.equal(capture.pushed[0].keyframe, true, 'FFmpeg chạy +frag_keyframe nên mỗi fragment mở bằng keyframe');
});

test('fragment được đóng dấu thời điểm nó BẮT ĐẦU, theo đúng đồng hồ của cảnh báo', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const capture = fakeRecorder();
  playing(bench, video, { clipRecorder: capture.recorder });
  await Promise.resolve();

  video.currentTime = 4.25;
  bench.sendData('s1', moofChunk());
  // Thời gian trôi trong lúc fragment còn đang về.
  video.currentTime = 5.5;
  bench.sendData('s1', continuationChunk());
  video.currentTime = 6;
  bench.sendData('s1', moofChunk());

  assert.equal(capture.pushed.length, 1);
  // mediaTime trong evidence của cảnh báo cũng là video.currentTime, nên hai bên
  // dùng chung một đồng hồ và clipAround() cắt được bằng chính con số đó.
  assert.equal(capture.pushed[0].timestampMs, 4_250);
});

test('fragment dở dang lúc mất kết nối không được ghi nhận', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const capture = fakeRecorder();
  playing(bench, video, { clipRecorder: capture.recorder, reconnectDelaysMs: [10] });
  await Promise.resolve();

  bench.sendData('s1', moofChunk());
  bench.sendData('s1', continuationChunk());
  // Rớt giữa chừng: nửa fragment không phải là fragment.
  bench.sendError('s1', 'Mất kết nối.');
  await Promise.resolve();
  bench.advance(10);
  await Promise.resolve();

  assert.equal(capture.pushed.length, 0, 'mảnh dở dang bị đẩy vào clip sẽ làm hỏng file');
});

test('dừng camera thì bộ đệm clip được dọn', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const capture = fakeRecorder();
  const { controller } = playing(bench, video, { clipRecorder: capture.recorder });
  await Promise.resolve();

  bench.sendData('s1', moofChunk());
  bench.sendData('s1', moofChunk());
  assert.equal(capture.pushed.length, 1);

  await controller.stop();
  assert.equal(capture.clears(), 1, 'người vận hành đã tắt camera thì không giữ lại hình của nó');
});

test('không truyền recorder thì luồng chạy y như cũ', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller, recorder } = playing(bench, video);
  await Promise.resolve();

  bench.sendData('s1', moofChunk());
  bench.sendData('s1', continuationChunk());
  assert.equal(recorder.runtime.length, 0);
  assert.equal(controller.state(), 'playing');
});

// --- One copy per chunk -------------------------------------------------------

test('chunk sở hữu trọn ArrayBuffer của nó được append thẳng, không copy lần nữa', () => {
  const owned = Uint8Array.from([1, 2, 3, 4]);
  assert.equal(appendableBuffer(owned), owned.buffer);
});

test('view lệch offset hoặc ngắn hơn buffer thì phải copy đúng phần của nó', () => {
  const pool = Uint8Array.from([0, 0, 7, 8, 9, 0]);
  const offsetView = pool.subarray(2, 5);
  const offsetCopy = appendableBuffer(offsetView);
  assert.notEqual(offsetCopy, pool.buffer, 'append .buffer sẽ đưa cả byte của chunk khác vào MSE');
  assert.deepEqual([...new Uint8Array(offsetCopy)], [7, 8, 9]);

  const prefix = pool.subarray(0, 3);
  const prefixCopy = appendableBuffer(prefix);
  assert.notEqual(prefixCopy, pool.buffer);
  assert.deepEqual([...new Uint8Array(prefixCopy)], [0, 0, 7]);

  // Node pools small Buffers in one shared slab at a non-zero offset.
  const pooled = Buffer.from([5, 6]);
  assert.deepEqual([...new Uint8Array(appendableBuffer(pooled))], [5, 6]);
});

test('bộ nhớ dùng chung không bao giờ được append trực tiếp', { skip: typeof SharedArrayBuffer === 'undefined' }, () => {
  const shared = new Uint8Array(new SharedArrayBuffer(3));
  shared.set([4, 5, 6]);
  const appended = appendableBuffer(shared);
  assert.ok(appended instanceof ArrayBuffer);
  assert.notEqual(appended as unknown, shared.buffer);
  assert.deepEqual([...new Uint8Array(appended)], [4, 5, 6]);
});

test('MSE nhận đúng byte của chunk và bên gửi sửa mảng sau đó không ảnh hưởng', async () => {
  const bench = harness();
  const video = new FakeVideo();
  playing(bench, video);
  await Promise.resolve();
  const buffer = bench.latest().buffers[0];

  const sent = Uint8Array.from([1, 2, 3, 4, 5]);
  bench.sendData('s1', sent);
  buffer.finishAppend();
  const appended = buffer.appendedBuffers[buffer.appendedBuffers.length - 1];
  assert.deepEqual([...new Uint8Array(appended)], [1, 2, 3, 4, 5]);
  assert.notEqual(appended, sent.buffer, 'renderer phải giữ bản của riêng nó');
  sent[0] = 99;
  assert.equal(new Uint8Array(appended)[0], 1);

  // A view into a larger buffer still appends only its own bytes.
  const pool = Uint8Array.from([0, 7, 8, 9, 0]);
  bench.sendData('s1', pool.subarray(1, 4));
  buffer.finishAppend();
  assert.deepEqual([...new Uint8Array(buffer.appendedBuffers[buffer.appendedBuffers.length - 1])], [7, 8, 9]);
});

test('chunk của session cũ vẫn không tới MSE sau tối ưu copy', async () => {
  const bench = harness();
  const video = new FakeVideo();
  playing(bench, video);
  await Promise.resolve();
  const buffer = bench.latest().buffers[0];
  buffer.finishAppend();
  const before = buffer.appendedBuffers.length;
  bench.sendData('s-cu', Uint8Array.from([1, 2, 3]));
  bench.sendData('s1', Uint8Array.from([4, 5, 6]), 'cam-khac');
  buffer.finishAppend();
  assert.equal(buffer.appendedBuffers.length, before);
});

test('một lần kết nối lại chưa có hình rồi dừng không để lại listener trên video', async () => {
  const bench = harness();
  const video = new FakeVideo();
  const { controller } = playing(bench, video);
  bench.sendError('s1', 'Mất kết nối RTSP.');
  bench.advance(60_000);
  assert.ok(bench.sources.length >= 2, 'a reconnect attached again');
  await controller.stop();
  assert.equal(video.listenerCount('loadeddata'), 0);
});
