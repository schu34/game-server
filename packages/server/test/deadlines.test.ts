import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { defineGame, defineSimultaneousGame, ErrorCode, noConfig, ok } from '@gs/sdk';
import { GameError, GameManager, GameRegistry, MemoryStore, type GameStore, type Logger } from '#src/index.ts';
import { CasStore } from '#test/fixtures/cas-store.ts';
import { counterGame, secretPickGame, type CounterState } from '#test/fixtures/games.ts';
import { captureLogger, LEVEL } from '#test/fixtures/logger.ts';
import { moveNow } from '#test/fixtures/move-now.ts';

const T0 = 1_000_000;

/** Fake setTimeout + Date, so deadlines fire deterministically. */
function useFakeTime(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
  return async (ms: number) => {
    t.mock.timers.tick(ms);
    // Deadline handlers are async (they go through the store); let them settle. setImmediate isn't mocked.
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
  };
}

async function timedGame(manager: GameManager, turnTimeMs = 1000) {
  const game = await manager.create('counter', { target: 10, turnTimeMs });
  const ann = await manager.join(game.id, 'Ann');
  const ben = await manager.join(game.id, 'Ben');
  await manager.start(game.id, ann.key);
  return { id: game.id, ann, ben };
}

const turnOf = async (manager: GameManager, id: string) => (await manager.get(id)).activePlayers;

describe('deadlines (timing primitives)', () => {
  it('exposes the deadline and fires onDeadline when it passes', async (t) => {
    const advance = useFakeTime(t);
    const store = new MemoryStore();
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame), store });
    const { id } = await timedGame(manager);

    const before = await manager.get(id);
    assert.equal(before.deadline, T0 + 1000);
    assert.deepEqual(before.activePlayers, ['p1']);

    const changes: number[] = [];
    manager.onChange(id, (v) => changes.push(v));

    await advance(999);
    assert.deepEqual(await turnOf(manager, id), ['p1']);

    await advance(1);
    const after = await manager.get(id);
    assert.deepEqual(after.activePlayers, ['p2']); // p1's turn was skipped
    assert.equal(after.version, before.version + 1);
    assert.equal(after.deadline, T0 + 2000);
    assert.deepEqual(changes, [after.version]); // SSE subscribers are notified like any change

    const record = (await store.get(id))!;
    assert.deepEqual(record.moves.at(-1), {
      kind: 'deadline',
      player: null,
      move: null,
      version: after.version,
      at: new Date(T0 + 1000).toISOString(),
    });

    await advance(1000);
    assert.deepEqual(await turnOf(manager, id), ['p1']); // and it keeps re-arming
    manager.close();
  });

  it("tells clients the server's time, so that they can work out the time left without trusting their own clock", async (t) => {
    const advance = useFakeTime(t);
    const serverTime = 50_000_000; // nothing like this machine's `Date.now()`
    const now = () => new Date(serverTime + Date.now() - T0);
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame), now });
    const { id } = await timedGame(manager);
    const read = async () => {
      const game = await manager.get(id);
      assert.ok(game.status === 'active');
      return { now: game.now, deadline: game.deadline };
    };

    assert.deepEqual(await read(), { now: serverTime, deadline: serverTime + 1000 });
    await advance(400); // the game hasn't changed, but a view made now has less time left
    assert.deepEqual(await read(), { now: serverTime + 400, deadline: serverTime + 1000 });
    manager.close();
  });

  it('a move that moves the deadline cancels the old timer', async (t) => {
    const advance = useFakeTime(t);
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame) });
    const { id, ann } = await timedGame(manager);

    await advance(600);
    await moveNow(manager, id, ann.key, { add: 1 }); // p2's turn now, deadline T0+1600
    await advance(600); // past the ORIGINAL deadline
    assert.deepEqual(await turnOf(manager, id), ['p2']);
    await advance(400);
    assert.deepEqual(await turnOf(manager, id), ['p1']);
    manager.close();
  });

  it('no timers for games without deadlines or after the game ends', async (t) => {
    const advance = useFakeTime(t);
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame) });
    const game = await manager.create('counter', { target: 1 }); // no turnTimeMs
    const ann = await manager.join(game.id, 'Ann');
    await manager.join(game.id, 'Ben');
    const started = await manager.start(game.id, ann.key);
    assert.equal(started.deadline, null);

    const timed = await timedGame(manager);
    for (let i = 0; i < 4; i++) {
      const [active] = await turnOf(manager, timed.id);
      await moveNow(manager, timed.id, active === 'p1' ? timed.ann.key : timed.ben.key, { add: 3 });
    }
    const finished = await manager.get(timed.id);
    assert.equal(finished.status, 'finished');
    assert.equal(finished.deadline, null);
    await advance(10_000);
    assert.equal((await manager.get(timed.id)).version, finished.version);
  });

  it('init arms timers for games loaded from a snapshot', async (t) => {
    const advance = useFakeTime(t);
    const registry = new GameRegistry().register(counterGame);
    const store = new MemoryStore();
    const original = new GameManager({ registry, store });
    const { id } = await timedGame(original);
    original.close(); // simulate the old process going away

    const restored = new GameManager({ registry, store: MemoryStore.fromSnapshot(store.snapshot()) });
    await restored.init();
    await advance(1000);
    assert.deepEqual(await turnOf(restored, id), ['p2']);
    restored.close();
  });

  it('init copes with games whose type is no longer registered', async (t) => {
    const advance = useFakeTime(t);
    const store = new MemoryStore();
    const original = new GameManager({
      registry: new GameRegistry().register(counterGame).register(secretPickGame),
      store,
    });
    await original.create('secret-pick'); // its type is dropped before the restart
    const { id } = await timedGame(original);
    original.close();

    const restored = new GameManager({ registry: new GameRegistry().register(counterGame), store });
    await restored.init(); // must not throw on the stale game
    await advance(1000);
    assert.deepEqual(await turnOf(restored, id), ['p2']);
    restored.close();
  });

  it('a deadline that already passed fires immediately on restore', async (t) => {
    const advance = useFakeTime(t);
    const registry = new GameRegistry().register(counterGame);
    const store = new MemoryStore();
    const original = new GameManager({ registry, store });
    const { id } = await timedGame(original);
    original.close();

    t.mock.timers.setTime(T0 + 5000); // "downtime" past the deadline
    const restored = new GameManager({ registry, store });
    await restored.init();
    await advance(0);
    assert.deepEqual(await turnOf(restored, id), ['p2']);
    restored.close();
  });

  it('reports (and does not loop on) an onDeadline that fails to move the deadline', async (t) => {
    const advance = useFakeTime(t);
    const stuck = defineGame<{ at: number }>({
      type: 'stuck',
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: ({ now }) => ({ at: now + 100 }),
      parseMove: () => ok(null),
      applyMove: (s) => ok(s),
      activePlayers: () => ['p1'],
      outcome: () => null,
      deadline: (s) => s.at,
      onDeadline: (s) => s, // bug: same deadline
    });
    const { logger, entries } = captureLogger();
    const manager = new GameManager({ registry: new GameRegistry().register(stuck), logger });
    const errors = () => entries.filter((e) => e.level === LEVEL.error);
    const game = await manager.create('stuck');
    const { game: started } = await manager.join(game.id, 'Solo');

    await advance(100);
    await advance(100);
    assert.equal(errors().length, 1);
    assert.equal(errors()[0]!.msg, 'deadline handler failed');
    assert.equal(errors()[0]!.gameId, game.id);
    assert.match((errors()[0]!.err as { message: string }).message, /did not move the deadline forward/);
    assert.equal((await manager.get(game.id)).version, started.version);
  });

  describe('when a game returns an invalid deadline', () => {
    /** A counter whose deadline becomes `invalid` once the count is above 0. */
    async function start(invalid: unknown, options: { store: GameStore; logger?: Logger }) {
      const broken = {
        ...counterGame,
        deadline: (state: CounterState) => (state.count === 0 ? T0 + 1000 : (invalid as number)),
        onDeadline: (state: CounterState) => ({ ...state, count: 1 }),
      };
      const manager = new GameManager({ registry: new GameRegistry().register(broken), ...options });
      return { manager, ...(await timedGame(manager)) };
    }

    for (const invalid of [NaN, Infinity, undefined, '2030-01-01']) {
      it(`rejects a move that leads to ${String(invalid)}, saving nothing`, async (t) => {
        useFakeTime(t);
        const store = new MemoryStore();
        const { manager, id, ann } = await start(invalid, { store });
        const before = await store.get(id);
        await assert.rejects(moveNow(manager, id, ann.key, { add: 1 }), {
          name: 'TypeError',
          message: `counter.deadline returned ${String(invalid)}, which is not a finite number or null`,
        });
        assert.deepEqual(await store.get(id), before);
        manager.close();
      });
    }

    it('reports one that onDeadline leads to, saving nothing', async (t) => {
      const advance = useFakeTime(t);
      const store = new MemoryStore();
      const { logger, entries } = captureLogger();
      const { manager, id } = await start(NaN, { store, logger });
      const before = await store.get(id);
      await advance(1000);
      const [error] = entries.filter((entry) => entry.level === LEVEL.error);
      assert.equal(error!.gameId, id);
      assert.match((error!.err as { message: string }).message, /counter\.deadline returned NaN/);
      assert.deepEqual(await store.get(id), before);
      manager.close();
    });

    it('accepts a fraction of a millisecond', async (t) => {
      useFakeTime(t);
      const { manager, id, ann } = await start(T0 + 1000.5, { store: new MemoryStore() });
      assert.equal((await moveNow(manager, id, ann.key, { add: 1 })).deadline, T0 + 1000.5);
      manager.close();
    });
  });

  describe('with several servers sharing a store', () => {
    const registry = new GameRegistry().register(counterGame);

    it("applies another server's deadline on time, even if that server is gone", async (t) => {
      const advance = useFakeTime(t);
      const store = new CasStore();
      const newServer = new GameManager({ registry, store });
      await newServer.init(); // starts first, when there is no game yet
      const oldServer = new GameManager({ registry, store });
      const { id } = await timedGame(oldServer, 8_000);
      oldServer.close();

      await advance(5_000); // the new server's next check finds the deadline
      await advance(2_999);
      assert.deepEqual(await turnOf(newServer, id), ['p1']);
      await advance(1);
      assert.deepEqual(await turnOf(newServer, id), ['p2']);
      newServer.close();
    });

    it('applies a deadline once, however many servers have a timer for it', async (t) => {
      const advance = useFakeTime(t);
      const store = new CasStore();
      const managers = [1, 2, 3].map(() => new GameManager({ registry, store }));
      const { id } = await timedGame(managers[0]!);
      for (const manager of managers) await manager.init();

      const before = await managers[0]!.get(id);
      await advance(1000);
      assert.equal((await managers[0]!.get(id)).version, before.version + 1);
      assert.equal(
        managers.reduce((sum, manager) => sum + manager.counters.deadlines, 0),
        1,
      );
      for (const manager of managers) manager.close();
    });
  });

  it('keeps checking after the store fails, and stops when closed', async (t) => {
    const advance = useFakeTime(t);
    let checks = 0;
    class FlakyStore extends MemoryStore {
      override async dueBy(time: number) {
        checks += 1;
        if (checks === 2) throw new Error('database down');
        return super.dueBy(time);
      }
    }
    const { logger, entries } = captureLogger();
    const manager = new GameManager({ registry: new GameRegistry(), store: new FlakyStore(), logger });
    await manager.init();
    await advance(5_000);
    assert.equal(entries.at(-1)?.msg, 'checking deadlines failed');
    await advance(5_000);
    assert.equal(checks, 3);
    manager.close();
    await advance(60_000);
    assert.equal(checks, 3);
  });

  it('retries a deadline that fails, waiting longer each time', async (t) => {
    const advance = useFakeTime(t);
    let broken = true;
    const attempts: number[] = [];
    const flaky = defineGame<{ at: number | null }>({
      type: 'flaky',
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: ({ now }) => ({ at: now }),
      parseMove: () => ok(null),
      applyMove: (s) => ok(s),
      activePlayers: () => ['p1'],
      outcome: () => null,
      deadline: (s) => s.at,
      onDeadline: (_, { now }) => {
        attempts.push(now - T0);
        if (broken) throw new Error('boom');
        return { at: null };
      },
    });
    const { logger } = captureLogger();
    const manager = new GameManager({ registry: new GameRegistry().register(flaky), logger });
    await manager.init();
    const { id } = await manager.create('flaky');
    await manager.join(id, 'Solo');
    for (let i = 0; i < 60; i++) {
      await advance(1_000);
      await advance(0); // a check may have armed a timer that is due at once
    }
    assert.equal(attempts.length, 3, `attempts at ${attempts}`);
    assert.ok(attempts[2]! - attempts[1]! > attempts[1]! - attempts[0]!, `attempts at ${attempts}`);

    broken = false;
    for (let i = 0; i < 60; i++) {
      await advance(1_000);
      await advance(0);
    }
    assert.equal((await manager.get(id)).deadline, null);
    assert.equal(attempts.length, 4);
    manager.close();
  });

  it('clears a saved deadline if the game no longer has any', async (t) => {
    const advance = useFakeTime(t);
    const store = new MemoryStore();
    const before = new GameManager({ registry: new GameRegistry().register(counterGame), store });
    const { id } = await timedGame(before);
    before.close();

    const { deadline: _, onDeadline: __, ...untimed } = counterGame;
    const after = new GameManager({ registry: new GameRegistry().register(untimed), store });
    await after.init();
    await advance(1000);
    const game = await after.get(id);
    assert.equal(game.deadline, null);
    assert.deepEqual(game.activePlayers, ['p1']); // otherwise unchanged
    after.close();
  });

  it('a move chosen before the deadline is rejected after a timer has applied it', async (t) => {
    const advance = useFakeTime(t);
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame) });
    const { id, ann } = await timedGame(manager);
    const seen = await manager.get(id);
    assert.ok(seen.status === 'active');
    await advance(1000); // Ann's turn is skipped...
    await advance(1000); // ...then Ben's, so it's Ann's turn again
    const now = await manager.get(id);
    assert.deepEqual(now.activePlayers, ['p1']);
    await assert.rejects(manager.move(id, ann.key, { add: 1 }, seen.phase), { code: ErrorCode.CONFLICT });
    assert.deepEqual(await manager.get(id), now);
    manager.close();
  });

  describe('a move after the deadline, before any timer acted on it', () => {
    /** Time moves on without timers firing, as when the server that had the timer is gone. */
    function lateClock() {
      let time = T0;
      return { now: () => new Date(time), set: (ms: number) => (time = T0 + ms) };
    }
    const isLate = (error: unknown) =>
      error instanceof GameError && error.code === ErrorCode.CONFLICT && /deadline/.test(error.message);

    it('is rejected, and the deadline is applied instead', async () => {
      const clock = lateClock();
      const store: GameStore = new CasStore({ conflicts: 1 });
      const manager = new GameManager({ registry: new GameRegistry().register(counterGame), store, now: clock.now });
      const { id, ann, ben } = await timedGame(manager, 60_000);
      const before = await manager.get(id);

      clock.set(59_999);
      await assert.rejects(moveNow(manager, id, 'wrong key', { add: 1 }), { code: ErrorCode.UNAUTHORIZED });
      clock.set(60_000);
      await assert.rejects(moveNow(manager, id, 'wrong key', { add: 1 }), { code: ErrorCode.UNAUTHORIZED });
      assert.equal((await manager.get(id)).version, before.version); // only a player's move applies it

      await assert.rejects(moveNow(manager, id, ann.key, { add: 1 }), isLate);
      const after = await manager.get(id);
      assert.equal(after.version, before.version + 1);
      assert.deepEqual(after.activePlayers, ['p2']);
      assert.ok(after.status === 'active');
      assert.equal((after.state as CounterState).count, 0);
      assert.equal((await store.get(id))!.moves.at(-1)!.kind, 'deadline');
      assert.equal(manager.counters.deadlines, 1);
      assert.equal(manager.counters.moves, 0);

      await moveNow(manager, id, ben.key, { add: 1 }); // the game goes on
      manager.close();
    });

    it('is accepted just before the deadline', async () => {
      const clock = lateClock();
      const manager = new GameManager({ registry: new GameRegistry().register(counterGame), now: clock.now });
      const { id, ann } = await timedGame(manager, 60_000);
      clock.set(59_999);
      assert.equal((await moveNow(manager, id, ann.key, { add: 1 })).activePlayers[0], 'p2');
      manager.close();
    });

    it("doesn't count for the next round of a simultaneous game", async () => {
      const guess = defineSimultaneousGame<{ rounds: number[] }, number>({
        type: 'guess',
        minPlayers: 2,
        maxPlayers: 2,
        parseConfig: noConfig,
        setup: () => ({ rounds: [] }),
        parseDecision: (input) => ok(input as number),
        resolve: (game, decisions) => ({ rounds: [...game.rounds, Object.keys(decisions).length] }),
        outcome: () => null,
        timeLimitMs: () => 60_000,
      });
      const clock = lateClock();
      const manager = new GameManager({ registry: new GameRegistry().register(guess), now: clock.now });
      const { id } = await manager.create('guess');
      const ann = await manager.join(id, 'Ann');
      const ben = await manager.join(id, 'Ben');
      await moveNow(manager, id, ann.key, 1);
      clock.set(60_001);
      await assert.rejects(moveNow(manager, id, ben.key, 2), isLate);
      const game = await manager.get(id);
      assert.ok(game.status === 'active');
      assert.deepEqual(game.state, {
        round: 2,
        deciders: ['p1', 'p2'],
        decided: [],
        waitingOn: ['p1', 'p2'],
        yourDecision: null,
        roundDeadline: T0 + 120_001,
        game: { rounds: [1] },
      });
      manager.close();
    });
  });

  it('registry requires deadline and onDeadline together', () => {
    const { onDeadline: _, ...halfTimed } = counterGame;
    assert.throws(() => new GameRegistry().register(halfTimed), /both deadline and onDeadline/);
  });

  it('timed state is plain JSON', async (t) => {
    useFakeTime(t);
    const manager = new GameManager({ registry: new GameRegistry().register(counterGame) });
    const { id } = await timedGame(manager);
    const view = await manager.get(id);
    assert.equal(view.status, 'active');
    const state = view.state as CounterState;
    assert.equal(state.turnStartedAt, T0);
    manager.close();
  });
});
