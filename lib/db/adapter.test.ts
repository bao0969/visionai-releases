import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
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
      // Typed so the API layer can answer 503 with a reason instead of letting
      // the throw escape as an unhandled 500 with an empty body.
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.match(error.message, /Vercel deployment requires TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/);
      // Nói luôn phải sửa ở đâu: đây là lỗi cấu hình, không phải lỗi mạng.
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
    // Thông điệp vẫn sạch: nó được phép đi vào body của response.
    await assert.rejects(adapter.execute({ sql: 'SELECT 1' }), (error: unknown) => {
      assert.ok(error instanceof DatabaseUnavailableError);
      assert.equal(error.message, '[database] Remote Turso query failed.');
      assert.doesNotMatch(error.message, /included its configuration/);
      // ...nhưng nguyên nhân thật không bị vứt đi nữa: nó nằm ở `cause` để lớp
      // route ghi ra log máy chủ, nơi duy nhất phân biệt được "sai token" với
      // "không kết nối được".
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
