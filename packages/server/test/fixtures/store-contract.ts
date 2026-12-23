import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { ErrorCode } from '@gs/sdk';
import { GameError, type GameRecord, type GameStore, type StartedRecord } from '../../src/index.ts';

/** A started game whose state is a list, to which each test update appends. */
function newRecord(): StartedRecord {
  return {
    id: randomUUID(), // unique, so the suite can run against a store that already holds games
    type: 'any',
    status: 'active',
    version: 0,
    config: { nested: { value: 1 } },
    seed: 'seed',
    players: [{ id: 'p1', name: 'Ann', keyHash: 'hash' }],
    outcome: null,
    deadline: null,
    moves: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: { items: [] },
  };
}

const itemsOf = (record: GameRecord | undefined) =>
  ((record as StartedRecord).state as { items: readonly number[] }).items;

/** The next version of the record, with an item added to its state. */
function append(record: GameRecord, item: number): GameRecord {
  return { ...record, version: record.version + 1, state: { items: [...itemsOf(record), item] } } as StartedRecord;
}

/** Change a record in place, which the types forbid, to check that the stored copy is out of reach anyway. */
function tamper(record: GameRecord, item: number): void {
  (itemsOf(record) as number[]).push(item);
}

/** The behaviour every `GameStore` must have. Call it at the top level of a test file, once per implementation. */
export function testStoreContract(name: string, createStore: () => GameStore | Promise<GameStore>): void {
  async function initStore() {
    const store = await createStore();
    await store.init();
    return store;
  }

  async function setup() {
    const store = await initStore();
    const record = newRecord();
    await store.create(record);
    return { store, record, id: record.id };
  }

  describe(`GameStore contract: ${name}`, () => {
    it('init can run again, also in parallel, and keeps the stored games', async () => {
      const { store, record, id } = await setup();
      await Promise.all([store.init(), store.init(), store.init()]);
      assert.deepEqual(await store.get(id), record);
    });

    it('creates and gets games', async () => {
      const { store, record, id } = await setup();
      const other = newRecord();
      await store.create(other);
      assert.deepEqual(await store.get(id), record);
      assert.deepEqual(await store.get(other.id), other);
      assert.equal(await store.get(randomUUID()), undefined);
    });

    it('create rejects an id that is taken and keeps the stored game', async () => {
      const { store, record, id } = await setup();
      await assert.rejects(store.create({ ...newRecord(), id, seed: 'other' }));
      assert.deepEqual(await store.get(id), record);
    });

    it('only one of several parallel creates with the same id succeeds', async () => {
      const store = await initStore();
      const record = newRecord();
      const results = await Promise.allSettled(['a', 'b', 'c'].map((seed) => store.create({ ...record, seed })));
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const winner = ['a', 'b', 'c'][results.findIndex((r) => r.status === 'fulfilled')];
      assert.equal((await store.get(record.id))?.seed, winner);
    });

    it('update saves the next record and returns the result', async () => {
      const { store, record, id } = await setup();
      const result = await store.update(id, (loaded) => {
        assert.deepEqual(loaded, record);
        return { next: append(loaded, 7), result: 'done' };
      });
      assert.equal(result, 'done');
      assert.deepEqual(await store.get(id), { ...record, version: 1, state: { items: [7] } });
    });

    it('update rejects a missing id with NOT_FOUND, without running fn or creating the game', async () => {
      const store = await initStore();
      const id = randomUUID();
      let ran = false;
      await assert.rejects(
        store.update(id, () => {
          ran = true;
          return { next: { ...newRecord(), id, version: 1 }, result: null };
        }),
        (error: unknown) => error instanceof GameError && error.code === ErrorCode.NOT_FOUND,
      );
      assert.equal(ran, false);
      assert.equal(await store.get(id), undefined);
    });

    it('parallel updates lose nothing', async () => {
      const { store, id } = await setup();
      const items = Array.from({ length: 20 }, (_, i) => i);
      const versions = await Promise.all(
        items.map((item) =>
          store.update(id, (record) => {
            const next = append(record, item);
            return { next, result: next.version };
          }),
        ),
      );
      const stored = await store.get(id);
      const byNumber = (a: number, b: number) => a - b;
      assert.deepEqual([...itemsOf(stored)].sort(byNumber), items);
      assert.equal(stored?.version, 20);
      // Each update built on a different version, and was told the one it saved.
      assert.deepEqual(
        [...versions].sort(byNumber),
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      assert.deepEqual(
        versions.map((version) => itemsOf(stored)[version - 1]),
        items,
      );
    });

    it('parallel updates of different games are independent', async () => {
      const { store, id } = await setup();
      const other = newRecord();
      await store.create(other);
      await Promise.all([
        store.update(id, (record) => ({ next: append(record, 1), result: null })),
        store.update(other.id, (record) => ({ next: append(record, 2), result: null })),
      ]);
      assert.deepEqual(itemsOf(await store.get(id)), [1]);
      assert.deepEqual(itemsOf(await store.get(other.id)), [2]);
    });

    it('a throw rejects the update, leaves the record unchanged and does not block later updates', async () => {
      const { store, record, id } = await setup();
      const boom = new Error('boom');
      const failed = store.update(id, () => {
        throw boom;
      });
      await assert.rejects(failed, (error: unknown) => error === boom);
      assert.deepEqual(await store.get(id), record);

      await store.update(id, (loaded) => ({ next: append(loaded, 2), result: null }));
      assert.deepEqual(itemsOf(await store.get(id)), [2]);
    });

    it('next: null saves nothing but still returns the result', async () => {
      const { store, record, id } = await setup();
      const result = await store.update(id, () => ({ next: null, result: 'unchanged' }));
      assert.equal(result, 'unchanged');
      assert.deepEqual(await store.get(id), record);
    });

    it("refuses to save a record that doesn't increase the version, or another game's", async () => {
      const { store, record, id } = await setup();
      await assert.rejects(
        store.update(id, (loaded) => ({ next: loaded, result: null })),
        /increase its version/,
      );
      const other = { ...newRecord(), version: 1 };
      await assert.rejects(
        store.update(id, () => ({ next: other, result: null })),
        /cannot save game/,
      );
      assert.deepEqual(await store.get(id), record);
      assert.equal(await store.get(other.id), undefined);
    });

    it('dueBy lists the deadlines up to a time, earliest first, as they change', async () => {
      const store = await initStore();
      const games = [3000, 1000.5, 2000, null].map((deadline) => ({ ...newRecord(), deadline }));
      for (const game of games) await store.create(game);
      const [late, early, middle, never] = games.map((game) => game.id) as [string, string, string, string];
      // The store may hold other games, so look only at these.
      const dueBy = async (time: number) =>
        (await store.dueBy(time)).filter(({ id }) => games.some((game) => game.id === id));
      const setDeadline = (id: string, deadline: number | null) =>
        store.update(id, (record) => ({ next: { ...record, version: record.version + 1, deadline }, result: null }));

      assert.deepEqual(await dueBy(1000), []);
      assert.deepEqual(await dueBy(2000), [
        { id: early, version: 0, deadline: 1000.5 },
        { id: middle, version: 0, deadline: 2000 }, // `time` itself is included
      ]);

      await setDeadline(early, 4000);
      await setDeadline(middle, null);
      await setDeadline(never, 500);
      assert.deepEqual(await dueBy(3999), [
        { id: never, version: 1, deadline: 500 },
        { id: late, version: 0, deadline: 3000 },
      ]);
    });

    it('never shares mutable references with the stored copy', async () => {
      const { store, record, id } = await setup();
      const original = structuredClone(record);

      tamper(record, 1); // what was passed to create
      assert.deepEqual(await store.get(id), original);

      tamper((await store.get(id))!, 2); // what get returned
      assert.deepEqual(await store.get(id), original);

      const leaked = await store.update(id, (loaded) => ({ next: null, result: loaded })); // what fn was given
      tamper(leaked, 3);
      assert.deepEqual(await store.get(id), original);

      const saved = await store.update(id, (loaded) => {
        const next = append(loaded, 4);
        return { next, result: next }; // what fn returned
      });
      tamper(saved, 5);
      assert.deepEqual(itemsOf(await store.get(id)), [4]);
    });
  });
}
