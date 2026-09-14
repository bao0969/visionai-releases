import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseUnavailableError } from './adapter.ts';
import { respondWithStore } from './store-response.ts';

test('store failure logs redact Turso credentials before reaching platform logs', async () => {
  const token = 'turso-secret-token-should-never-be-logged';
  const url = 'libsql://visionai-prod-private.example.turso.io';
  const previousToken = process.env.TURSO_AUTH_TOKEN;
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const originalConsoleError = console.error;
  const logged: unknown[][] = [];

  process.env.TURSO_AUTH_TOKEN = token;
  process.env.TURSO_DATABASE_URL = url;
  console.error = (...args: unknown[]) => { logged.push(args); };

  try {
    const response = await respondWithStore('alerts', {}, async () => {
      throw new DatabaseUnavailableError('[database] Remote Turso query failed.', {
        cause: new Error(`request to ${url}?authToken=${token} failed`),
      });
    });

    assert.equal(response.status, 503);
    const output = JSON.stringify(logged);
    assert.equal(output.includes(token), false);
    assert.equal(output.includes(url), false);
    assert.match(output, /\*\*\*/);
  } finally {
    console.error = originalConsoleError;
    if (previousToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = previousToken;
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
  }
});
