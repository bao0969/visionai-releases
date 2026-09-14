import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { GET as healthGET } from '../../app/api/health/route.ts';
import { createDatabaseAdapter, DatabaseUnavailableError, setTursoClientFactoryForTests } from './adapter.ts';

test('selects local SQLite when Turso is not configured', async () => {
  const adapter = createDatabaseAdapter({ localFilename: ':memory:', environment: {} });
  try {
    assert.equal(adapter.kind, 'local');
    await adapter.execute({ sql: 'CREATE TABLE selected (value TEXT)' });
  } finally {
    adapter.close();
  }
});

test('fails loudly on Vercel when Turso credentials are missing', () => {
  assert.throws(
    () => createDatabaseAdapter({ localFilename: ':memory:', environment: { VERCEL: '1' } }),
    (error: unknown) => {
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.match(error.message, /Vercel deployment requires TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/);
      assert.match(error.message, /Environment Variables/);
      return true;
    },
  );
});

test('nửa cấu hình cũng là lỗi cấu hình có kiểu, không phải lỗi lạ', () => {
  assert.throws(
    () => createDatabaseAdapter({
      localFilename: ':memory:',
      environment: { TURSO_DATABASE_URL: 'https://example.invalid' },
    }),
    (error: unknown) => {
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.match(error.message, /must be configured together/);
      return true;
    },
  );
});

test('selects the remote client when both Turso settings are present', async () => {
  const sqlite = new Database(':memory:');
  let created = false;
  setTursoClientFactoryForTests(() => {
    created = true;
    return {
      async execute(statement) {
        const input = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
        const prepared = sqlite.prepare(input.sql);
        if (prepared.reader) {
          const rows = prepared.all(...Object.values(input.args || {}));
          return { rows, rowsAffected: 0 } as never;
        }
        const result = prepared.run(...Object.values(input.args || {}));
        return { rows: [], rowsAffected: result.changes } as never;
      },
      async batch() { return []; },
      close() { sqlite.close(); },
    };
  });
  const adapter = createDatabaseAdapter({
    localFilename: ':memory:',
    environment: {
      VERCEL: '1',
      TURSO_DATABASE_URL: 'https://example.invalid',
      TURSO_AUTH_TOKEN: 'test-only-placeholder',
    },
  });
  try {
    assert.equal(adapter.kind, 'turso');
    assert.equal(created, true);
    await adapter.execute({ sql: 'CREATE TABLE selected (value TEXT)' });
  } finally {
    adapter.close();
    setTursoClientFactoryForTests();
  }
});

test('does not expose remote configuration through client errors', async () => {
  setTursoClientFactoryForTests(() => ({
    async execute() { throw new Error('third-party error included its configuration'); },
    async batch() { throw new Error('third-party error included its configuration'); },
    close() {},
  }));
  const adapter = createDatabaseAdapter({
    localFilename: ':memory:',
    environment: {
      VERCEL: '1',
      TURSO_DATABASE_URL: 'https://example.invalid',
      TURSO_AUTH_TOKEN: 'test-placeholder',
    },
  });
  try {
    await assert.rejects(adapter.execute({ sql: 'SELECT 1' }), (error: unknown) => {
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.equal(error.message, '[database] Remote Turso query failed.');
      assert.doesNotMatch(error.message, /included its configuration/);
      assert.match((error.cause as Error).message, /included its configuration/);
      return true;
    });
    await assert.rejects(adapter.batch([{ sql: 'SELECT 1' }]), (error: unknown) => {
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.equal(error.message, '[database] Remote Turso transaction failed.');
      assert.match((error.cause as Error).message, /included its configuration/);
      return true;
    });
  } finally {
    adapter.close();
    setTursoClientFactoryForTests();
  }
});

function rememberHealthEnvironment() {
  return {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
    commit: process.env.VERCEL_GIT_COMMIT_SHA,
  };
}

function restoreHealthEnvironment(original: ReturnType<typeof rememberHealthEnvironment>) {
  for (const [name, value] of Object.entries({
    VERCEL: original.vercel,
    TURSO_DATABASE_URL: original.url,
    TURSO_AUTH_TOKEN: original.token,
    VERCEL_GIT_COMMIT_SHA: original.commit,
  })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test('health probe checks the active local database without exposing configuration', async () => {
  const original = rememberHealthEnvironment();
  delete process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  process.env.VERCEL_GIT_COMMIT_SHA = '1234567890abcdef';
  try {
    const response = await healthGET();
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('cache-control')?.includes('no-store'));
    const payload = await response.json() as Record<string, unknown>;
    assert.equal(payload.status, 'ok');
    assert.equal(payload.database, 'ok');
    assert.equal(payload.backend, 'local');
    assert.equal(payload.commit, '1234567890ab');
    assert.equal(JSON.stringify(payload).includes('TURSO_'), false);
  } finally {
    restoreHealthEnvironment(original);
  }
});

test('health probe returns 503 when production persistence is unavailable', async () => {
  const original = rememberHealthEnvironment();
  process.env.VERCEL = '1';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  try {
    const response = await healthGET();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    const payload = await response.json() as Record<string, unknown>;
    assert.equal(payload.status, 'degraded');
    assert.equal(payload.database, 'unavailable');
    assert.equal(JSON.stringify(payload).includes('TURSO_DATABASE_URL'), false);
    assert.equal(JSON.stringify(payload).includes('TURSO_AUTH_TOKEN'), false);
  } finally {
    restoreHealthEnvironment(original);
  }
});

test('health probe verifies a Turso round trip and never returns its credentials', async () => {
  const original = rememberHealthEnvironment();
  const secretUrl = 'https://health-test.example.invalid';
  const secretToken = 'health-test-super-secret-token';
  let executed = false;
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = secretUrl;
  process.env.TURSO_AUTH_TOKEN = secretToken;
  setTursoClientFactoryForTests(() => ({
    async execute() {
      executed = true;
      return { rows: [{ ok: 1 }], rowsAffected: 0 } as never;
    },
    async batch() { return []; },
    close() {},
  }));
  try {
    const response = await healthGET();
    assert.equal(response.status, 200);
    assert.equal(executed, true);
    const body = await response.text();
    assert.doesNotMatch(body, new RegExp(secretToken));
    assert.doesNotMatch(body, new RegExp(secretUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const payload = JSON.parse(body) as Record<string, unknown>;
    assert.equal(payload.backend, 'turso');
  } finally {
    setTursoClientFactoryForTests();
    restoreHealthEnvironment(original);
  }
});
