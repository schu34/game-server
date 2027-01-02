import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineGame, err, ErrorCode, noConfig, ok } from '@gs/sdk';
import { GameError, GameManager, GameRegistry, MemoryStore, type GameRecord, type GameUpdate } from '#src/index.ts';
import { CasStore } from '#test/fixtures/cas-store.ts';
import { counterGame } from '#test/fixtures/games.ts';
import { captureLogger } from '#test/fixtures/logger.ts';
import { moveNow } from '#test/fixtures/move-now.ts';

const T0 = 1_000_000;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

describe('GameManager on a store that retries updates', () => {
  it('runs side effects once per saved change, however often the update is computed', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    const { logger, entries } = captureLogger();
    const store = new CasStore({ conflicts: 2 });
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame), store, logger });

    const { id } = await manager.create('counter', { target: 4, turnTimeMs: 1000 });
    const versions: number[] = [];
    manager.onChange(id, (version) => versions.push(version));

    const ann = await manager.join(id, 'Ann'); // v1
    const ben = await manager.join(id, 'Ben'); // v2
    await manager.start(id, ann.key); // v3; also proves the returned key is the one that was saved
    await moveNow(manager, id, ann.key, { add: 3 }); // v4
    t.mock.timers.tick(1000); // v5: Ben runs out of time
    await settle();
    await moveNow(manager, id, ann.key, { add: 1 }); // v6: Ann wins

    assert.equal(store.attempts, 6 * 3);
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(manager.counters, { created: 1, started: 1, finished: 1, moves: 2, deadlines: 1 });
    assert.deepEqual(
      entries.map((entry) => entry.msg),
      [
        'game created',
        'player joined',
        'player joined',
        'game started',
        'move',
        'deadline fired',
        'move',
        'game finished',
      ],
    );

    const record = (await store.get(id))!;
    assert.deepEqual(
      record.players.map((player) => player.name),
      ['Ann', 'Ben'],
    );
    assert.deepEqual(
      record.moves.map(({ kind, version }) => [kind, version]),
      [
        ['move', 4],
        ['deadline', 5],
        ['move', 6],
      ],
    );
    assert.equal((await manager.get(id, ben.key)).you, 'p2');
  });

  it('a rejected move has no side effects', async () => {
    const store = new CasStore({ conflicts: 1 });
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame), store });
    const { id } = await manager.create('counter');
    const ann = await manager.join(id, 'Ann');
    await manager.join(id, 'Ben');
    await manager.start(id, ann.key);
    const before = { record: await store.get(id), counters: manager.counters };
    let changes = 0;
    manager.onChange(id, () => changes++);

    await assert.rejects(moveNow(manager, id, ann.key, { add: 7 }));
    assert.deepEqual({ record: await store.get(id), counters: manager.counters }, before);
    assert.equal(changes, 0);
  });

  it('two managers sharing a store never lose or double-book a player', async () => {
    const store = new CasStore();
    const registry = new GameRegistry().register(counterGame);
    const managers = [new GameManager({ registry, store }), new GameManager({ registry, store })];
    const { id } = await managers[0]!.create('counter');

    const results = await Promise.allSettled(['A', 'B', 'C', 'D', 'E'].map((n, i) => managers[i % 2]!.join(id, n)));
    const joined = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    const refused = results.filter((r) => r.status === 'rejected').map((r) => r.reason as unknown);
    assert.deepEqual(joined.map((j) => j.playerId).sort(), ['p1', 'p2', 'p3']);
    assert.ok(refused.every((error) => error instanceof GameError && error.code === ErrorCode.CONFLICT));
    for (const { playerId, key } of joined) assert.equal((await managers[1]!.get(id, key)).you, playerId);
  });
});

/** Saves at once, but the next update after `hold()` only reports back when released, as over a slow network. */
class LateReplyStore extends MemoryStore {
  #gate: Promise<void> | undefined;

  hold(): () => void {
    let release!: () => void;
    this.#gate = new Promise((resolve) => (release = resolve));
    return release;
  }

  override async update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T> {
    const gate = this.#gate;
    this.#gate = undefined;
    const result = await super.update(id, fn);
    await gate;
    return result;
  }
}

/** Each move sets the deadline to that many ms from now, or clears it with null. */
const alarmGame = defineGame<{ at: number | null; fired: number }, { in: number | null }>({
  type: 'alarm',
  minPlayers: 1,
  maxPlayers: 1,
  parseConfig: noConfig,
  setup: () => ({ at: null, fired: 0 }),
  parseMove(input) {
    const ms = (input as { in?: unknown } | null)?.in;
    return ms === null || typeof ms === 'number' ? ok({ in: ms }) : err('in must be a number or null');
  },
  applyMove: (state, move, _player, { now }) => ok({ ...state, at: move.in === null ? null : now + move.in }),
  activePlayers: () => ['p1'],
  outcome: () => null,
  deadline: (state) => state.at,
  onDeadline: (state) => ({ at: null, fired: state.fired + 1 }),
});

describe('GameManager when saved changes are reported out of order', () => {
  /** Make two moves, and hear about the older one last. */
  async function outOfOrder(older: { in: number | null }, newer: { in: number | null }) {
    const store = new LateReplyStore();
    const manager = new GameManager({ registry: new GameRegistry().register(alarmGame), store });
    const { id } = await manager.create('alarm');
    const { key, game } = await manager.join(id, 'Solo');
    assert.ok(game.status !== 'lobby');
    const versions: number[] = [];
    manager.onChange(id, (version) => versions.push(version));

    const release = store.hold();
    const late = manager.move(id, key, older, game.phase);
    const { version } = await moveNow(manager, id, key, newer);
    release();
    assert.equal((await late).version, version - 1);
    assert.deepEqual(versions, [version, version - 1]); // each change is still announced once

    const fired = async () => {
      await settle();
      const game = await manager.get(id);
      assert.ok(game.status !== 'lobby');
      return (game.state as { fired: number }).fired;
    };
    return { manager, fired };
  }

  it("an older change doesn't replace a newer deadline timer", async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    const { manager, fired } = await outOfOrder({ in: 5000 }, { in: 1000 });
    t.mock.timers.tick(999);
    assert.equal(await fired(), 0);
    t.mock.timers.tick(1);
    assert.equal(await fired(), 1); // not at 5000
    t.mock.timers.tick(10_000);
    assert.equal(await fired(), 1);
    manager.close();
  });

  it("an older change without a deadline doesn't cancel a newer timer", async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    const { manager, fired } = await outOfOrder({ in: null }, { in: 1000 });
    t.mock.timers.tick(1000);
    assert.equal(await fired(), 1);
    manager.close();
  });

  it("an older change's deadline never fires once a newer change cleared it", async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
    const { manager, fired } = await outOfOrder({ in: 1000 }, { in: null });
    t.mock.timers.tick(10_000);
    assert.equal(await fired(), 0);
    assert.equal(manager.counters.deadlines, 0);
    manager.close();
  });
});
