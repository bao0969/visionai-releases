import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createDatabaseAdapter, setTursoClientFactoryForTests } from './adapter.ts';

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
    /Vercel deployment requires TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/,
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
    await assert.rejects(adapter.execute({ sql: 'SELECT 1' }), /^Error: \[database\] Remote Turso query failed\.$/);
    await assert.rejects(adapter.batch([{ sql: 'SELECT 1' }]), /^Error: \[database\] Remote Turso transaction failed\.$/);
  } finally {
    adapter.close();
    setTursoClientFactoryForTests();
  }
});
