import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createClient, type Client, type InValue } from '@tursodatabase/serverless/compat';

export type DatabaseValue = InValue;
export type DatabaseRow = Record<string, DatabaseValue>;
export type DatabaseStatement = { sql: string; args?: readonly DatabaseValue[] };
export type DatabaseResult = { rows: DatabaseRow[]; rowsAffected: number };

export type DatabaseAdapter = {
  readonly kind: 'local' | 'turso';
  execute(statement: DatabaseStatement): Promise<DatabaseResult>;
  batch(statements: readonly DatabaseStatement[]): Promise<DatabaseResult[]>;
  close(): void;
};

type RuntimeEnvironment = {
  VERCEL?: string;
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
};

type RemoteClient = Pick<Client, 'execute' | 'batch' | 'close'>;
type RemoteClientFactory = (config: { url: string; authToken: string }) => RemoteClient;

let remoteClientFactory: RemoteClientFactory = createClient;

function localResult(result: { rows?: unknown[]; changes?: number }): DatabaseResult {
  return {
    rows: (result.rows || []) as DatabaseRow[],
    rowsAffected: result.changes || 0,
  };
}

function createLocalAdapter(filename: string): DatabaseAdapter {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const database = new Database(filename);
  database.pragma('journal_mode = WAL');

  function run(statement: DatabaseStatement): DatabaseResult {
    const prepared = database.prepare(statement.sql);
    const args = statement.args ? [...statement.args] : [];
    if (prepared.reader) return localResult({ rows: prepared.all(...args) });
    return localResult(prepared.run(...args));
  }

  return {
    kind: 'local',
    async execute(statement) {
      return run(statement);
    },
    async batch(statements) {
      return database.transaction(() => statements.map(run))();
    },
    close() {
      database.close();
    },
  };
}

function createTursoAdapter(url: string, authToken: string): DatabaseAdapter {
  const client = remoteClientFactory({ url, authToken });
  return {
    kind: 'turso',
    async execute(statement) {
      try {
        const result = await client.execute({ sql: statement.sql, args: [...(statement.args || [])] });
        return { rows: result.rows as unknown as DatabaseRow[], rowsAffected: result.rowsAffected };
      } catch {
        throw new Error('[database] Remote Turso query failed.');
      }
    },
    async batch(statements) {
      try {
        const results = await client.batch(statements.map((statement) => ({
          sql: statement.sql,
          args: [...(statement.args || [])],
        })), 'write');
        return results.map((result) => ({
          rows: result.rows as DatabaseRow[],
          rowsAffected: result.rowsAffected,
        }));
      } catch {
        throw new Error('[database] Remote Turso transaction failed.');
      }
    },
    close() {
      client.close();
    },
  };
}

export function createDatabaseAdapter(options: {
  localFilename: string;
  environment?: RuntimeEnvironment;
}): DatabaseAdapter {
  const environment = options.environment || process.env;
  const url = environment.TURSO_DATABASE_URL?.trim();
  const authToken = environment.TURSO_AUTH_TOKEN?.trim();
  const isVercel = environment.VERCEL === '1';

  if (isVercel && (!url || !authToken)) {
    const missing = [!url && 'TURSO_DATABASE_URL', !authToken && 'TURSO_AUTH_TOKEN'].filter(Boolean).join(' and ');
    throw new Error(`[database] Vercel deployment requires ${missing}. Local SQLite fallback is disabled.`);
  }
  if (url || authToken) {
    if (!url || !authToken) {
      throw new Error('[database] TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be configured together.');
    }
    try {
      return createTursoAdapter(url, authToken);
    } catch {
      throw new Error('[database] Remote Turso client initialization failed.');
    }
  }
  return createLocalAdapter(options.localFilename);
}

/** Replaces network access in tests. Passing no factory restores the production client. */
export function setTursoClientFactoryForTests(factory?: RemoteClientFactory) {
  remoteClientFactory = factory || createClient;
}
