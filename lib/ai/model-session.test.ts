import assert from 'node:assert/strict';
import test from 'node:test';
import { commitProbedSession, ModelLoadCancelledError, ModelSessionError } from './model-session.ts';
import { resolveModelRegistry, validateSessionContract } from './model-registry.ts';
import { probeSessionShape, releaseSessions } from '../../app/vision.ts';
import type { ModelAvailability } from './model-registry.ts';
import type { ModelManifest, OrtSession } from '../../app/vision.ts';

// A stand-in for the onnxruntime-web module: probeSessionShape() only ever uses
// its Tensor constructor.
const ort = {
  Tensor: class {
    type: string;
    data: Float32Array;
    dims: readonly number[];
    constructor(type: string, data: Float32Array, dims: readonly number[]) {
      this.type = type;
      this.data = data;
      this.dims = dims;
    }
  },
} as unknown as Parameters<typeof probeSessionShape>[0];

type FakeSession = OrtSession & { releaseCalls: number };

/** A session that looks healthy to everything except an actual run: it declares
 * input and output names, which is exactly the state that used to pass contract
 * validation after the probe had already failed. */
function fakeSession(run: (feeds: unknown) => Promise<unknown>): FakeSession {
  const session = {
    inputNames: ['images'],
    outputNames: ['output0'],
    run,
    release: async () => {
      session.releaseCalls += 1;
    },
    releaseCalls: 0,
  };
  return session as unknown as FakeSession;
}

const availabilityOf = (overrides: Record<string, unknown> = {}): ModelAvailability => {
  const manifest = {
    knife: {
      url: '/models/knife/model.onnx',
      externalData: [],
      classes: ['knife'],
      threshold: 0.3,
      inputSize: 512,
      published: true,
      inputShape: [1, 3, 512, 512],
      ...overrides,
    },
  } as unknown as ModelManifest;
  return resolveModelRegistry(manifest).models.knife;
};

/** The same wiring ensureModel() uses, minus React: real probe, real contract
 * check, a registry we can inspect. */
function commit(session: FakeSession, availability = availabilityOf(), label = 'model dao') {
  const registered: FakeSession[] = [];
  const promise = commitProbedSession(label, {
    probe: () => probeSessionShape(ort, session, availability.inputSize),
    validate: (probe) => validateSessionContract(availability, session, probe),
    release: () => releaseSessions([session]),
    register: () => registered.push(session),
  });
  return { promise, registered };
}

const goodOutput = async () => ({ output0: { dims: [1, 5, 8400] } });

test('session.run ném lỗi thì load thất bại, giải phóng đúng một lần và không đăng ký', async () => {
  const session = fakeSession(async () => {
    throw new Error('ORT run failed: invalid graph');
  });
  const { promise, registered } = commit(session);

  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ModelSessionError);
    // Người vận hành đọc đúng chuỗi này trên màn hình khởi động, nên nó phải
    // nói được cả tên model lẫn nguyên nhân.
    assert.match(error.message, /model dao/);
    assert.match(error.message, /invalid graph/);
    assert.equal((error.cause as Error).name, 'SessionProbeError');
    return true;
  });
  assert.equal(session.releaseCalls, 1);
  assert.deepEqual(registered, []);
});

test('probe không có tensor output thì load thất bại, giải phóng đúng một lần và không đăng ký', async () => {
  const session = fakeSession(async () => ({}));
  const { promise, registered } = commit(session);

  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ModelSessionError);
    assert.match(error.message, /model dao/);
    assert.match(error.message, /output0/);
    return true;
  });
  assert.equal(session.releaseCalls, 1);
  assert.deepEqual(registered, []);
});

test('probe trả null vẫn bị coi là lỗi, không phải "không có gì để kiểm tra"', async () => {
  const session = fakeSession(goodOutput);
  const registered: FakeSession[] = [];
  // Đây chính là hợp đồng cũ của probeSessionShape(): thất bại báo bằng null.
  // validateSessionContract() bỏ qua mọi luật hình dạng khi không có probe, nên
  // một session đã chết vẫn trả về 0 vi phạm.
  const promise = commitProbedSession('model dao', {
    probe: async () => null,
    validate: (probe) => validateSessionContract(availabilityOf(), session, probe),
    release: () => releaseSessions([session]),
    register: () => registered.push(session),
  });

  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ModelSessionError);
    assert.match(error.message, /model dao/);
    return true;
  });
  assert.equal(session.releaseCalls, 1);
  assert.deepEqual(registered, []);
});

test('sai hợp đồng input/output thì giải phóng đúng một lần và không đăng ký', async () => {
  // 3 kênh không đủ cho 1 lớp + 4 giá trị box.
  const session = fakeSession(async () => ({ output0: { dims: [1, 3, 8400] } }));
  const { promise, registered } = commit(session);

  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ModelSessionError);
    assert.match(error.message, /model dao/);
    assert.match(error.message, /outputAttributes/);
    return true;
  });
  assert.equal(session.releaseCalls, 1);
  assert.deepEqual(registered, []);
});

test('probe hợp lệ thì session được đăng ký và không bị giải phóng', async () => {
  const session = fakeSession(goodOutput);
  const { promise, registered } = commit(session);

  const probe = await promise;
  assert.deepEqual(probe.outputDims, [1, 5, 8400]);
  assert.deepEqual(probe.inputShape, [1, 3, 512, 512]);
  assert.deepEqual(registered, [session]);
  assert.equal(session.releaseCalls, 0);
});

test('register ném lỗi thì session vẫn được giải phóng, không để rò rỉ', async () => {
  const session = fakeSession(goodOutput);
  const promise = commitProbedSession('model dao', {
    probe: () => probeSessionShape(ort, session, 512),
    validate: () => [],
    release: () => releaseSessions([session]),
    register: () => {
      throw new Error('setState sau khi unmount');
    },
  });

  await assert.rejects(promise, /setState sau khi unmount/);
  assert.equal(session.releaseCalls, 1);
});

test('release thất bại không che mất nguyên nhân thật của lỗi tải model', async () => {
  const session = fakeSession(async () => {
    throw new Error('ORT run failed');
  });
  const promise = commitProbedSession('model dao', {
    probe: () => probeSessionShape(ort, session, 512),
    validate: () => [],
    release: () => {
      throw new Error('release cũng hỏng');
    },
    register: () => {
      throw new Error('không được đăng ký');
    },
  });

  await assert.rejects(promise, /ORT run failed/);
});

test('model tải xong sau khi đã dừng camera thì được trả lại, không đăng ký', async () => {
  const session = fakeSession(goodOutput);
  const registered: FakeSession[] = [];
  // Đúng cảnh loadOptionalModels gặp phải: người dùng bấm Dừng trong lúc model
  // dao còn đang tải. stopCamera() đã dọn sessionsRef rồi, nên nếu session này
  // vẫn được ghi vào đó thì không còn ai giải phóng nó nữa.
  let stopped = false;
  const promise = commitProbedSession('model dao', {
    probe: () => probeSessionShape(ort, session, 512),
    validate: () => [],
    release: () => releaseSessions([session]),
    register: () => {
      if (stopped) throw new ModelLoadCancelledError('Đã dừng camera trước khi model dao tải xong.');
      registered.push(session);
    },
  });
  stopped = true;

  await assert.rejects(promise, (error: unknown) => {
    // Phân biệt được với lỗi tải thật, để không báo nhầm "chưa tải được".
    assert.ok(error instanceof ModelLoadCancelledError);
    assert.ok(!(error instanceof ModelSessionError));
    assert.match(error.message, /model dao/);
    return true;
  });
  assert.equal(session.releaseCalls, 1);
  assert.deepEqual(registered, []);
});
