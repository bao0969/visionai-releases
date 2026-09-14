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

/** A persistence failure the API must report as "temporarily unavailable" rather
 * than let escape as an unhandled 500.
 *
 * The message stays free of third-party text on purpose: a client error can
 * quote the database URL or the token back at us, and this string is allowed to
 * reach a response body. The detail rides on `cause` instead, so a caller can log
 * it server-side — previously it was dropped entirely, which left the platform
 * log as useless as the browser console for telling "not configured" apart from
 * "token rejected" and "cannot reach the database". */
export class DatabaseUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabaseUnavailableError';
  }
}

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
  // WAL lets one writer and many readers proceed, but a second writer still gets
  // SQLITE_BUSY immediately unless it is told to wait. The desktop build opens
  // this same file from more than one process, so give a contended write a few
  // seconds to get its turn instead of surfacing as a lost event.
  database.pragma('busy_timeout = 5000');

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
      } catch (error) {
        throw new DatabaseUnavailableError('[database] Remote Turso query failed.', { cause: error });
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
      } catch (error) {
        throw new DatabaseUnavailableError('[database] Remote Turso transaction failed.', { cause: error });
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
    // Deliberately fatal rather than falling back: a serverless filesystem is
    // per-invocation and read-only, so a local SQLite file would accept writes
    // that vanish, which is worse than refusing to store anything.
    throw new DatabaseUnavailableError(
      `[database] Vercel deployment requires ${missing}. `
      + 'Set it in Vercel > Settings > Environment Variables, then redeploy. '
      + 'Local SQLite fallback is disabled on serverless.',
    );
  }
  if (url || authToken) {
    if (!url || !authToken) {
      throw new DatabaseUnavailableError(
        '[database] TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be configured together.',
      );
    }
    try {
      return createTursoAdapter(url, authToken);
    } catch (error) {
      throw new DatabaseUnavailableError(
        '[database] Remote Turso client initialization failed.',
        { cause: error },
      );
    }
  }
  return createLocalAdapter(options.localFilename);
}

/** Replaces network access in tests. Passing no factory restores the production client. */
export function setTursoClientFactoryForTests(factory?: RemoteClientFactory) {
  remoteClientFactory = factory || createClient;
}
