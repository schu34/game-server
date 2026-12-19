/**
 * Runs against a real Postgres, given by TEST_DATABASE_URL (`pnpm run db:up` starts one). Everything happens
 * in a schema of its own, dropped at the end, so the database's other contents are left alone.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { GameRecord, Logger } from '@gs/server';
import { testStoreContract } from '@gs/server/store-contract';
import { Client, type PoolConfig } from 'pg';
import { PostgresStore } from '../src/index.ts';

const url = process.env.TEST_DATABASE_URL;
if (url) {
  testPostgresStore(url);
} else if (process.env.CI) {
  throw new Error('TEST_DATABASE_URL must be set in CI, so that these tests are never skipped there');
} else {
  describe('PostgresStore', { skip: 'set TEST_DATABASE_URL to run (see README)' }, () => {});
}

function testPostgresStore(connectionString: string): void {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString });
  const opened: PostgresStore[] = [];
  const warnings: unknown[] = [];
  const logger = { warn: (fields: unknown) => warnings.push(fields) } as unknown as Logger;

  /** A store with its own connections, like a separate server has. */
  async function open(config: PoolConfig = {}): Promise<PostgresStore> {
    const pool = { connectionString, options: `-c search_path=${schema}`, ...config };
    const store = await PostgresStore.open({ pool, logger });
    opened.push(store);
    return store;
  }

  let store: PostgresStore;
  before(async () => {
    await admin.connect();
    await admin.query(`create schema ${schema}`);
    // Several at once, on an empty schema: servers may start together.
    [store] = (await Promise.all([open(), open(), open(), open()])) as [PostgresStore, ...PostgresStore[]];
  });
  after(async () => {
    await Promise.all(opened.map((s) => s.close()));
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  });

  testStoreContract('PostgresStore', () => store);

  describe('PostgresStore', () => {
    it('keeps games when the server restarts', async () => {
      const record = newRecord();
      const first = await PostgresStore.open({
        pool: { connectionString, options: `-c search_path=${schema}` },
        logger,
      });
      await first.create(record);
      await first.close();
      assert.deepEqual(await (await open()).get(record.id), record);
    });

    it('loses no updates when several servers change the same game', async () => {
      const servers = await Promise.all([open(), open(), open()]);
      const record = newRecord();
      await store.create(record);

      let runs = 0;
      const updates = Array.from({ length: 30 }, (_, i) =>
        servers[i % servers.length]!.update(record.id, (game) => {
          runs += 1;
          const next = { ...game, version: game.version + 1, seed: `${game.seed},${i}` };
          return { next, result: null };
        }),
      );
      await Promise.all(updates);

      const saved = await store.get(record.id);
      assert.equal(saved?.version, 30);
      assert.equal(new Set(saved?.seed.split(',')).size, 31); // the original seed and every update's addition
      assert.ok(runs > 30, 'some updates should have collided, or this test proves nothing');
    });

    it('keeps the version and status columns in step with the record', async () => {
      const record = newRecord();
      await store.create(record);
      await store.update(record.id, (game) => ({
        next: { ...game, version: 5, status: 'finished', state: null },
        result: null,
      }));
      const { rows } = await admin.query(`select version, status from ${schema}.games where id = $1`, [record.id]);
      assert.deepEqual(rows, [{ version: 5, status: 'finished' }]);
    });

    it('stores any string a client can send', async () => {
      const name = 'nul \u0000, lone surrogate \ud800, emoji 🎲, quote \' " \\';
      const record = { ...newRecord(), players: [{ id: 'p1', name, keyHash: 'hash' }] };
      await store.create(record);
      assert.deepEqual(await store.get(record.id), record);
    });

    it('treats an id that Postgres cannot store as missing', async () => {
      assert.equal(await store.get('a\0b'), undefined);
    });

    it('reconnects after losing an idle connection', async () => {
      // One connection, so that once its loss is logged, the next query must use a new one.
      const name = `${schema}_idle`;
      const single = await open({ max: 1, idleTimeoutMillis: 0, application_name: name });
      const record = newRecord();
      await single.create(record);

      assert.equal(warnings.length, 0);
      await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1', [name]);
      const deadline = Date.now() + 5_000;
      while (warnings.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
      assert.equal(warnings.length, 1, 'the lost connection should be logged');
      assert.deepEqual(await single.get(record.id), record);
    });

    it('rejects when it cannot connect', async () => {
      const pool = { connectionString: 'postgres://postgres@127.0.0.1:1/none' };
      await assert.rejects(PostgresStore.open({ pool, logger }), /ECONNREFUSED/);
    });
  });
}

function newRecord(): GameRecord {
  return {
    id: randomUUID(),
    type: 'any',
    status: 'lobby',
    version: 0,
    config: null,
    seed: 'seed',
    players: [],
    outcome: null,
    moves: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}
