import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const [fileArgument, ...argumentsAfterFile] = process.argv.slice(2);
if (!fileArgument) {
  console.error('Usage: pnpm run backup:verify -- <snapshot.db> [--require table_a,table_b]');
  process.exit(2);
}

const requireIndex = argumentsAfterFile.indexOf('--require');
const requiredTables = requireIndex >= 0
  ? (argumentsAfterFile[requireIndex + 1] ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  : [];
for (const table of requiredTables) {
  assert.match(table, /^[A-Za-z_][A-Za-z0-9_]*$/, `Invalid table name: ${table}`);
}

const filename = path.resolve(fileArgument);
const size = statSync(filename).size;
assert.ok(size > 0, 'Backup file is empty.');
const digest = createHash('sha256');
for await (const chunk of createReadStream(filename)) digest.update(chunk);
const sha256 = digest.digest('hex');
const database = new Database(filename, { readonly: true, fileMustExist: true });

try {
  const integrity = database.pragma('integrity_check', { simple: true });
  assert.equal(integrity, 'ok', `SQLite integrity_check failed: ${String(integrity)}`);
  const foreignKeyFailures = database.pragma('foreign_key_check').length;
  assert.equal(foreignKeyFailures, 0, `SQLite foreign_key_check found ${foreignKeyFailures} issue(s).`);

  const tables = database.prepare(`SELECT name FROM sqlite_schema
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map((row) => String(row.name));
  const present = new Set(tables);
  const missing = requiredTables.filter((table) => !present.has(table));
  assert.deepEqual(missing, [], `Missing required tables: ${missing.join(', ')}`);

  const rows = Object.fromEntries(tables.map((table) => {
    // Names come from sqlite_schema itself and are quoted as identifiers.
    const escaped = table.replaceAll('"', '""');
    const count = Number(database.prepare(`SELECT COUNT(*) AS n FROM "${escaped}"`).get().n);
    return [table, count];
  }));

  console.log(JSON.stringify({ ok: true, bytes: size, sha256, tables, rows }, null, 2));
} finally {
  database.close();
}
