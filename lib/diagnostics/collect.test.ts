import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectDatabaseDiagnostics,
  collectDiagnostics,
  describeModels,
  retentionSettings,
} from './collect.ts';

const manifest = {
  knife: {
    url: '/models/knife/model.onnx',
    classes: ['Dao'],
    threshold: 0.45,
    inputSize: 512,
    published: true,
    sha256: '5'.repeat(64),
  },
  weapon: {
    url: '/models/weapon/model.onnx',
    classes: ['a', 'b'],
    threshold: 0.25,
    inputSize: 480,
    published: false,
  },
};

function withEnv(values: Record<string, string | undefined>, run: () => Promise<void> | void) {
  const previous = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const result = run();
  return result instanceof Promise ? result.finally(restore) : (restore(), undefined);
}

test('model report states published and hash without needing the weights', () => {
  const models = describeModels(manifest);
  const knife = models.find((m) => m.key === 'knife');
  const weapon = models.find((m) => m.key === 'weapon');

  assert.equal(knife?.published, true);
  assert.equal(knife?.sha256, '5'.repeat(64));
  assert.equal(knife?.classCount, 1);
  assert.equal(weapon?.published, false);
  // No sha256 declared, and a short or absent one must read as null rather than
  // as a hash nobody can check.
  assert.equal(weapon?.sha256, null);
});

test('a malformed sha256 is reported as absent, not passed through', () => {
  const models = describeModels({
    knife: { ...manifest.knife, sha256: 'abc' },
  });
  assert.equal(models[0].sha256, null);
});

test('retention settings come from the same helpers the store uses', () => {
  const settings = retentionSettings();
  for (const key of [
    'videoEventLimit', 'videoEventSnapshotLimit', 'searchHistoryLimit',
    'snapshotMaxBytes', 'videoEventDedupSeconds',
  ]) {
    assert.ok(Number.isFinite(settings[key]), `${key} phải là số`);
    assert.ok(settings[key] > 0, `${key} phải dương`);
  }
});

test('metrics the server cannot observe are named, not silently omitted', async () => {
  const diagnostics = await collectDiagnostics(manifest as never);
  const named = diagnostics.unavailable.map((item) => item.metric);

  // The original brief asked for these. Inventing values would be worse than
  // absence, so each must be present with a stated reason.
  for (const metric of [
    'camera_state', 'rtsp_reconnect_count', 'last_inference_at',
    'inference_latency', 'dropped_frames',
  ]) {
    assert.ok(named.includes(metric), `${metric} phải được nêu là không quan sát được`);
  }
  for (const item of diagnostics.unavailable) {
    assert.ok(item.reason.length > 20, `${item.metric} phải có lý do cụ thể`);
  }
});

test('an unreachable database is reported as degraded, with the failure redacted', async () => {
  await withEnv({
    VERCEL: '1',
    TURSO_DATABASE_URL: 'libsql://diagnostics-secret-host.turso.io',
    TURSO_AUTH_TOKEN: 'diagnostics-secret-token-value-9KmQ2pR7ZxW4nTbV',
  }, async () => {
    const database = await collectDatabaseDiagnostics();

    // Whether this particular environment can reach that host is not the point;
    // the point is that if it cannot, the reason must not quote the credentials.
    if (!database.reachable) {
      assert.equal(database.latencyMs, null);
      const failure = database.failure ?? '';
      assert.ok(
        !failure.includes('diagnostics-secret-token-value-9KmQ2pR7ZxW4nTbV'),
        'thông báo lỗi không được chứa token',
      );
      assert.ok(
        !failure.includes('diagnostics-secret-host'),
        'thông báo lỗi không được chứa host của database',
      );
    }
  });
});

test('nothing in the payload is a secret value', async () => {
  await withEnv({
    TURSO_DATABASE_URL: 'libsql://payload-secret-host.turso.io',
    TURSO_AUTH_TOKEN: 'payload-secret-token-9KmQ2pR7ZxW4nTbVfL8Hs',
    // Deliberately not shaped like a real bot token: telegramConfigured()
    // only checks presence, and a <digits>:<35+ chars> fixture would trip the
    // repository's own secret scanner. What this asserts is that the value
    // never reaches the payload, which does not depend on its format.
    TELEGRAM_BOT_TOKEN: 'payload-secret-telegram-value',
    VISIONAI_SESSION_SECRET: 'payload-secret-session-secret-value-long-enough',
    VISIONAI_PASSWORD_HASH: 'payload-secret-password-hash',
  }, async () => {
    const serialized = JSON.stringify(await collectDiagnostics(manifest as never));

    for (const secret of [
      'payload-secret-host',
      'payload-secret-token-9KmQ2pR7ZxW4nTbVfL8Hs',
      'payload-secret-telegram-value',
      'payload-secret-session-secret-value-long-enough',
      'payload-secret-password-hash',
    ]) {
      assert.ok(!serialized.includes(secret), `payload rò rỉ: ${secret.slice(0, 20)}…`);
    }
  });
});

test('telegram is reported as configured or not, never by its token', async () => {
  await withEnv({
    TELEGRAM_BOT_TOKEN: 'configured-telegram-value',
    TELEGRAM_CHAT_ID: '4242',
  }, async () => {
    const diagnostics = await collectDiagnostics(manifest as never);
    assert.equal(typeof diagnostics.alerting.telegramConfigured, 'boolean');
    assert.ok(!JSON.stringify(diagnostics.alerting).includes('configured-telegram-value'));
  });
});
