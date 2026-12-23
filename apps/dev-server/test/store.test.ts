import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryStore, type Logger } from '@gs/server';
import { PostgresStore } from '@gs/store-postgres';
import { createStore } from '../src/store.ts';

const DATABASE_URL = 'postgres://user:secret@localhost:5432/games'; // never connected to

function create(env: NodeJS.ProcessEnv) {
  const warnings: string[] = [];
  const logger = { warn: (message: string) => warnings.push(message) } as unknown as Logger;
  return { ...createStore(env, logger), warnings };
}

describe('createStore', () => {
  it('keeps games in memory by default', () => {
    for (const env of [{}, { STORE: '' }, { STORE: 'memory' }, { STORE: 'memory', DATABASE_URL }]) {
      const { type, store, warnings } = create(env);
      assert.equal(type, 'memory');
      assert.ok(store instanceof MemoryStore);
      assert.deepEqual(warnings, []);
    }
  });

  it('warns if DATABASE_URL is set but no store is chosen', () => {
    const { type, warnings } = create({ DATABASE_URL });
    assert.equal(type, 'memory');
    assert.match(warnings.join(), /STORE=postgres/);
  });

  it('uses Postgres when asked to', async () => {
    const { type, store, close } = create({ STORE: 'postgres', DATABASE_URL });
    assert.equal(type, 'postgres');
    assert.ok(store instanceof PostgresStore);
    await close();
  });

  it('rejects wrong settings, without repeating the URL', () => {
    assert.throws(() => create({ STORE: 'postgress', DATABASE_URL }), /STORE must be "memory" or "postgres"/);
    assert.throws(() => create({ STORE: 'postgres' }), /needs DATABASE_URL/);
    for (const url of ['user:secret@localhost/games', 'https://user:secret@localhost', 'postgres://user:secret@:bad']) {
      assert.throws(
        () => create({ STORE: 'postgres', DATABASE_URL: url }),
        (error: Error) => /must look like/.test(error.message) && !error.message.includes('secret'),
      );
    }
  });
});
