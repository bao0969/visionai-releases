import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliverAlert,
  startAlertNotification,
  deliverJson,
  deliveryIdempotencyKey,
  type AlertDeliveryPayload,
  type DeliveryEnvironment,
  type FetchResponseLike,
} from './alert-delivery.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function env(responses: Array<FetchResponseLike | Error>, retryDelaysMs: readonly number[] = [1, 1, 1]) {
  const calls: Call[] = [];
  const slept: number[] = [];
  let index = 0;
  const environment: DeliveryEnvironment = {
    retryDelaysMs,
    sleep: async (ms) => { slept.push(ms); },
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { environment, calls, slept };
}

const ok = (status = 200): FetchResponseLike => ({ ok: true, status, json: async () => ({ stored: true }) });
const fail = (status: number, error?: string): FetchResponseLike =>
  ({ ok: false, status, json: async () => (error ? { error } : {}) });

test('thành công thì chỉ gọi một lần và báo ok', async () => {
  const { environment, calls } = env([ok()]);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', { a: 1 }, 'key-1');
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['Idempotency-Key'], 'key-1');
});

// --- Regression: a non-ok response was treated exactly like success ---------

test('HTTP 500 được coi là thất bại và thử lại trong hạn mức', async () => {
  const { environment, calls, slept } = env([fail(500, 'Kho dữ liệu lỗi')], [1, 1]);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'key-1');
  assert.equal(result.ok, false);
  assert.equal(result.status, 500);
  assert.equal(result.error, 'Kho dữ liệu lỗi');
  assert.equal(result.attempts, 3, 'một lần đầu cộng hai lần thử lại');
  assert.equal(calls.length, 3);
  assert.deepEqual(slept, [1, 1]);
  assert.equal(result.retryable, true);
});

test('HTTP 401 không thử lại vì phiên đã hết hạn', async () => {
  const { environment, calls } = env([fail(401, 'Chưa đăng nhập.')]);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'key-1');
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.error, 'Chưa đăng nhập.');
  assert.equal(calls.length, 1, 'lỗi xác thực thử lại cũng vô ích');
  assert.equal(result.retryable, false);
});

test('HTTP 413 (ảnh quá lớn) báo đúng lý do, không thử lại', async () => {
  const { environment, calls } = env([fail(413, 'Dữ liệu cảnh báo quá lớn.')]);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'key-1');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Dữ liệu cảnh báo quá lớn.');
  assert.equal(calls.length, 1);
});

test('lỗi mạng được thử lại rồi thành công', async () => {
  const { environment, calls } = env([new Error('Failed to fetch'), ok()]);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'key-1');
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(calls.length, 2);
});

test('thân phản hồi không phải JSON vẫn báo mã trạng thái', async () => {
  const broken: FetchResponseLike = { ok: false, status: 502, json: async () => { throw new Error('not json'); } };
  const { environment } = env([broken], []);
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'key-1');
  assert.equal(result.error, 'HTTP 502');
});

test('khóa idempotency ổn định theo sự kiện, không theo lần gửi', () => {
  const event = {
    cameraId: 'cam-1',
    behavior: 'sitting_phone',
    trackId: 7,
    occurredAt: '2026-09-13T01:02:03.456Z',
    frameId: 912,
  };
  assert.equal(deliveryIdempotencyKey(event), deliveryIdempotencyKey({ ...event }));
  assert.notEqual(deliveryIdempotencyKey(event), deliveryIdempotencyKey({ ...event, trackId: 8 }));
  assert.notEqual(deliveryIdempotencyKey(event), deliveryIdempotencyKey({ ...event, frameId: 913 }));
  assert.notEqual(deliveryIdempotencyKey(event), deliveryIdempotencyKey({ ...event, behavior: 'crowd' }));
  assert.match(deliveryIdempotencyKey(event), /^evt_[0-9a-f]{8}_[0-9a-f]{8}$/);
});

function payload(overrides: Partial<AlertDeliveryPayload> = {}): AlertDeliveryPayload {
  return {
    id: 'evt_abc_def',
    label: 'Cảnh báo ngồi cầm điện thoại · người #7',
    level: 'warning',
    time: '13/09/2026 08:00:00',
    occurredAt: '2026-09-13T01:00:00.000Z',
    cameraId: 'cam-1',
    cameraName: 'Cổng trước',
    image: 'data:image/jpeg;base64,abc',
    evidence: {
      behavior: 'sitting_phone',
      trackId: 7,
      frameId: 912,
      mediaTime: 91.2,
      confidence: 0.55,
      confidenceBasis: 'phone_detection_score',
      reason: 'giữ liên tục 1600ms',
      modelVersion: 'coco@sha256:abc',
      configVersion: 'cfg-1',
    },
    ...overrides,
  };
}

test('cảnh báo mức warning gửi lịch sử và chỉ mục, không gửi push', async () => {
  const { environment, calls } = env([ok()]);
  const report = await deliverAlert(environment, payload());
  assert.equal(report.synced, true);
  assert.deepEqual(calls.map((call) => call.url), ['/api/alerts', '/api/video-events/ingest']);
  assert.deepEqual(report.results.map((result) => result.target), ['alert_history', 'video_index']);
});

test('cảnh báo nguy hiểm gửi thêm push nhưng push lỗi không làm mất trạng thái đã lưu', async () => {
  // The push is started first, so it receives the first response.
  const { environment } = env([fail(500), ok()], []);
  const report = await deliverAlert(environment, payload({ level: 'danger' }));
  assert.equal(report.synced, true, 'push là best-effort');
  assert.equal(report.results.find((result) => result.target === 'notification')?.ok, false);
});

test('lưu lịch sử thất bại thì báo chưa đồng bộ', async () => {
  const { environment } = env([fail(401, 'Chưa đăng nhập.')], []);
  const report = await deliverAlert(environment, payload());
  assert.equal(report.synced, false);
  assert.equal(report.results[0].error, 'Chưa đăng nhập.');
});

test('confidence null được giữ nguyên, không bị đổi thành 0', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload({
    evidence: { ...payload().evidence, confidence: null, confidenceBasis: 'not_a_model_score' },
  }));
  const indexed = JSON.parse(calls[1].body) as { confidence: number | null; attributes: Record<string, unknown> };
  assert.equal(indexed.confidence, null);
  assert.equal(indexed.attributes.confidence_basis, 'not_a_model_score');
});

test('payload chỉ mục mang đủ dấu vết khung hình để người review tìm lại', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload());
  const indexed = JSON.parse(calls[1].body) as { attributes: Record<string, unknown> };
  assert.equal(indexed.attributes.frame_id, 912);
  assert.equal(indexed.attributes.media_time, 91.2);
  assert.equal(indexed.attributes.track_id, 7);
  assert.equal(indexed.attributes.model_version, 'coco@sha256:abc');
  assert.equal(indexed.attributes.config_version, 'cfg-1');
  assert.equal(indexed.attributes.reason, 'giữ liên tục 1600ms');
});

test('mọi lần gửi của một sự kiện dùng chung một khóa idempotency', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload({ level: 'danger' }));
  const keys = new Set(calls.map((call) => call.headers['Idempotency-Key']));
  assert.deepEqual([...keys], ['evt_abc_def']);
  const history = calls.find((call) => call.url === '/api/alerts');
  assert.equal(JSON.parse(history?.body ?? '{}').id, 'evt_abc_def', 'id bản ghi chính là khóa, nên lưu lại là ghi đè');
});

// --- clip đi kèm cảnh báo: ghi nhận là CÓ, nhưng byte không lên máy chủ ---

function indexedAttributes(calls: Array<{ url: string; body: string }>) {
  const indexed = calls.find((call) => call.url === '/api/video-events/ingest');
  assert.ok(indexed, 'không thấy lần gửi nào vào chỉ mục sự kiện');
  return (JSON.parse(indexed.body) as { attributes: Record<string, unknown> }).attributes;
}

test('cảnh báo có clip ghi lại khoảng thời gian clip bao phủ', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload({
    clip: { startMs: 85_000, endMs: 91_200, byteLength: 2_400_000 },
  }));

  const attributes = indexedAttributes(calls);
  assert.equal(attributes.clip_available, true);
  assert.equal(attributes.clip_start_ms, 85_000);
  assert.equal(attributes.clip_end_ms, 91_200);
  assert.equal(attributes.clip_duration_ms, 6_200);
  assert.equal(attributes.clip_bytes, 2_400_000);
});

test('byte của clip không bao giờ được gửi lên máy chủ', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload({
    clip: { startMs: 85_000, endMs: 91_200, byteLength: 2_400_000 },
  }));

  // Ảnh bằng chứng đã bị chặn ở 512KB vì cơ sở dữ liệu không phải kho video;
  // một clip vài megabyte lại càng không được đi vào đó.
  for (const call of calls) {
    assert.ok(call.body.length < 100_000, `thân yêu cầu ${call.url} phình lên ${call.body.length} byte`);
    assert.doesNotMatch(call.body, /"clip_bytes":\s*"/, 'clip không được nhúng dưới dạng chuỗi');
  }
  const attributes = indexedAttributes(calls);
  assert.equal(typeof attributes.clip_bytes, 'number', 'chỉ ghi kích thước, không ghi nội dung');
});

test('không có clip thì không khai gì cả, không khai là "không có"', async () => {
  const { environment, calls } = env([ok()]);
  await deliverAlert(environment, payload());

  const attributes = indexedAttributes(calls);
  // Ghi clip_available: false sẽ là khẳng định "đã hỏi camera và không có", khác
  // hẳn với "chưa từng hỏi".
  assert.equal('clip_available' in attributes, false);
  assert.equal('clip_duration_ms' in attributes, false);
});

test('clip không làm thay đổi việc gửi lịch sử hay push', async () => {
  const { environment, calls } = env([ok()]);
  const report = await deliverAlert(environment, payload({
    level: 'danger',
    clip: { startMs: 0, endMs: 1_000, byteLength: 10 },
  }));

  assert.equal(report.synced, true);
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/api/alerts/notify', '/api/alerts', '/api/video-events/ingest'],
  );
  const history = JSON.parse(calls[1].body) as Record<string, unknown>;
  assert.equal('clip' in history, false, 'lịch sử cảnh báo không nhận thêm trường nào');
});

test('push của cảnh báo nguy hiểm không chờ hai lần ghi cơ sở dữ liệu', async () => {
  const started: string[] = [];
  let releaseHistory: () => void = () => {};
  const environment: DeliveryEnvironment = {
    retryDelaysMs: [],
    sleep: async () => {},
    fetch: (url) => {
      started.push(url);
      if (url === '/api/alerts') {
        return new Promise((resolve) => { releaseHistory = () => resolve(ok()); });
      }
      return Promise.resolve(ok());
    },
  };
  const delivery = deliverAlert(environment, payload({ level: 'danger' }));
  await Promise.resolve();
  // History is still in flight; the push has already gone.
  assert.deepEqual(started, ['/api/alerts/notify', '/api/alerts']);
  releaseHistory();
  const report = await delivery;
  assert.equal(report.synced, true);
  assert.deepEqual(report.results.map((result) => result.target), ['alert_history', 'video_index', 'notification']);
});

test('a danger notification bypasses a previous alert blocked in the history queue', async () => {
  let releaseHistory: () => void = () => {};
  let notificationCalls = 0;
  const environment: DeliveryEnvironment = {
    retryDelaysMs: [], sleep: async () => {},
    fetch: (url) => {
      if (url === '/api/alerts/notify') {
        notificationCalls++;
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ sent: true }) });
      }
      if (url === '/api/alerts' && notificationCalls === 0) {
        return new Promise((resolve) => { releaseHistory = () => resolve(ok()); });
      }
      return Promise.resolve(ok());
    },
  };
  const previous = deliverAlert(environment, payload());
  await Promise.resolve();
  const danger = payload({ id: 'urgent_fixture', level: 'danger' });
  const notification = startAlertNotification(environment, danger);
  const queued = previous.then(() => deliverAlert(environment, danger, notification));
  assert.equal(notificationCalls, 1, 'push starts before the previous history write settles');
  releaseHistory();
  const report = await queued;
  assert.equal(report.synced, true);
  assert.equal(report.results.find((entry) => entry.target === 'notification')?.ok, true);
  assert.equal(notificationCalls, 1, 'entering the history queue does not send it again');
});

test('một yêu cầu treo không chặn mãi: hết hạn thì tính là lỗi mạng và thử lại', async () => {
  let calls = 0;
  const environment: DeliveryEnvironment = {
    retryDelaysMs: [1],
    attemptTimeoutMs: 20,
    sleep: async () => undefined,
    fetch: async () => {
      calls += 1;
      if (calls === 1) return new Promise<FetchResponseLike>(() => undefined);
      return ok();
    },
  };
  const result = await deliverJson(environment, 'alert_history', '/api/alerts', {}, 'evt_hang');
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
});

test('thông báo chỉ thành công khi máy chủ nói đã gửi', async () => {
  const notSent: FetchResponseLike = { ok: true, status: 200, json: async () => ({ sent: false, reason: 'not-configured' }) };
  const refused = await deliverJson(env([notSent]).environment, 'notification', '/api/alerts/notify', {}, 'evt_n');
  assert.equal(refused.ok, false);
  assert.equal(refused.retryable, false);
  assert.match(refused.error ?? '', /not-configured/);
  const sent: FetchResponseLike = { ok: true, status: 200, json: async () => ({ sent: true }) };
  assert.equal((await deliverJson(env([sent]).environment, 'notification', '/api/alerts/notify', {}, 'evt_n')).ok, true);
  const transient = await deliverJson(env([fail(503), sent]).environment, 'notification', '/api/alerts/notify', {}, 'evt_n');
  assert.equal(transient.ok, true);
  assert.equal(transient.attempts, 2, 'a 503 from a Telegram timeout is retried');
});

test('thân phản hồi treo sau khi đã có header cũng bị hết hạn', async () => {
  let calls = 0;
  const stalledBody: FetchResponseLike = { ok: true, status: 200, json: () => new Promise(() => undefined) };
  const environment: DeliveryEnvironment = {
    retryDelaysMs: [1],
    attemptTimeoutMs: 20,
    sleep: async () => undefined,
    fetch: async () => { calls += 1; return calls === 1 ? stalledBody : { ok: true, status: 200, json: async () => ({ sent: true }) }; },
  };
  const result = await deliverJson(environment, 'notification', '/api/alerts/notify', {}, 'evt_body');
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
});

test('a closed Messenger window surfaces the recovery instruction without retrying', async () => {
  const detail = 'Messenger đã hết cửa sổ 24 giờ. Hãy nhắn một tin từ tài khoản nhận tới Page rồi thử lại.';
  const { environment, calls } = env([{
    ok: false, status: 424, json: async () => ({ sent: false, reason: 'window-closed', detail }),
  }]);
  const result = await deliverJson(environment, 'notification', '/api/alerts/notify', {}, 'closed');
  assert.equal(result.ok, false);
  assert.equal(result.error, detail);
  assert.equal(calls.length, 1);
});
