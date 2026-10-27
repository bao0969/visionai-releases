import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseUnavailableError, setTursoClientFactoryForTests } from './adapter.ts';
import { closeAlertHistoryStoreForTests, listAlerts } from '../alert-history/store.ts';
import { closeVideoEventStoreForTests, queryVideoEvents } from '../video-search/event-store.ts';
import { closeCandidateStoreForTests, listCandidates } from '../ai-review/candidate-store.ts';
import { closeModelLabStoreForTests, listTrainingJobs } from '../ai-review/model-lab-store.ts';

const stores = [
  { name: 'alerts', close: closeAlertHistoryStoreForTests, read: () => listAlerts() },
  { name: 'video events', close: closeVideoEventStoreForTests, read: () => queryVideoEvents() },
  { name: 'review candidates', close: closeCandidateStoreForTests, read: () => listCandidates() },
  { name: 'model lab', close: closeModelLabStoreForTests, read: () => listTrainingJobs() },
];

for (const failure of ['half-configured', 'client-construction'] as const) {
  test(`remote ${failure} must not masquerade as empty data outside Vercel`, async (t) => {
    const names = ['VERCEL', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'] as const;
    const saved = names.map((name) => process.env[name]);
    delete process.env.VERCEL;
    process.env.TURSO_DATABASE_URL = 'https://example.invalid';
    if (failure === 'half-configured') delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = 'test-placeholder';
    setTursoClientFactoryForTests(() => { throw new Error('simulated client construction failure'); });
    try {
      for (const store of stores) {
        await t.test(store.name, async () => {
          await store.close();
          try {
            await assert.rejects(store.read(), DatabaseUnavailableError);
            // A failed initialization is retried rather than cached as an empty store.
            await assert.rejects(store.read(), DatabaseUnavailableError);
          } finally { await store.close(); }
        });
      }
    } finally {
      setTursoClientFactoryForTests();
      for (let index = 0; index < names.length; index += 1) {
        const value = saved[index];
        if (value === undefined) delete process.env[names[index]];
        else process.env[names[index]] = value;
      }
    }
  });
}
