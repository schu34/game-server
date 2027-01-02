import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineGame, err, ErrorCode, noConfig, notYourTurn, ok, type GameView, type Json } from '@gs/sdk';
import { GameError, GameManager, GameRegistry, MemoryStore } from '#src/index.ts';
import { assertJson } from '#src/core/json.ts';
import { counterGame, secretPickGame, type CounterState, type SecretPickState } from '#test/fixtures/games.ts';
import { LEVEL, captureLogger } from '#test/fixtures/logger.ts';
import { moveNow } from '#test/fixtures/move-now.ts';

function setup() {
  const registry = new GameRegistry().register(counterGame).register(secretPickGame);
  const store = new MemoryStore();
  return { manager: new GameManager({ registry, store }), store, registry };
}

/** The state of a started game; fails the test if the game is still in the lobby. */
function stateOf<TState = unknown>(view: GameView): TState {
  assert.ok(view.status !== 'lobby', `expected a started game, got status ${view.status}`);
  return view.state as TState;
}

function phaseOf(view: GameView): number {
  assert.ok(view.status !== 'lobby', `expected a started game, got status ${view.status}`);
  return view.phase;
}

async function rejects(promise: Promise<unknown>, code: ErrorCode) {
  await assert.rejects(promise, (error: unknown) => error instanceof GameError && error.code === code);
}

describe('GameRegistry', () => {
  it('rejects duplicate types and bad player counts', () => {
    const registry = new GameRegistry().register(counterGame);
    assert.throws(() => registry.register(counterGame), /already registered/);
    assert.throws(
      () => registry.register({ ...counterGame, type: 'bad', minPlayers: 3, maxPlayers: 2 }),
      /invalid player counts/,
    );
  });
});

describe('GameManager reads', () => {
  it('get() returns the last saved game while a move is being saved, and the new one once it resolves', async () => {
    class SlowStore extends MemoryStore {
      override async update<T>(...args: Parameters<MemoryStore['update']>): Promise<T> {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return super.update(...args) as Promise<T>;
      }
    }
    const registry = new GameRegistry().register(counterGame);
    // A stopped clock, so that two views of the same version are equal.
    const manager = new GameManager({ registry, store: new SlowStore(), now: () => new Date(0) });
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    await manager.join(game.id, 'Ben');
    const started = await manager.start(game.id, ann.key);

    const move = manager.move(game.id, ann.key, { add: 2 }, phaseOf(started));
    assert.deepEqual(await manager.get(game.id, ann.key), started); // reads don't wait for writes
    const moved = await move;
    assert.equal(stateOf<CounterState>(moved).count, 2);
    assert.deepEqual(await manager.get(game.id, ann.key), moved);
  });
});

describe('GameManager lifecycle (sequential game)', () => {
  it('create → join → auto-start when full', async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    assert.equal(game.status, 'lobby');
    assert.ok(!('state' in game)); // no state until the game starts

    await manager.join(game.id, 'Ann');
    await manager.join(game.id, 'Ben');
    const joined = await manager.join(game.id, 'Cat');
    assert.equal(joined.game.status, 'active');
    assert.deepEqual(joined.game.activePlayers, ['p1']);
    assert.deepEqual(joined.game.players, [
      { id: 'p1', name: 'Ann' },
      { id: 'p2', name: 'Ben' },
      { id: 'p3', name: 'Cat' },
    ]);
    await rejects(manager.join(game.id, 'Dan'), ErrorCode.CONFLICT);
  });

  it('start early once minPlayers have joined; only players can start', async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    await rejects(manager.start(game.id, ann.key), ErrorCode.CONFLICT); // not enough players
    await manager.join(game.id, 'Ben');
    await rejects(manager.start(game.id, 'not-a-key'), ErrorCode.UNAUTHORIZED);
    await rejects(manager.start(game.id, undefined), ErrorCode.UNAUTHORIZED);
    const started = await manager.start(game.id, ann.key);
    assert.equal(started.status, 'active');
    await rejects(manager.start(game.id, ann.key), ErrorCode.CONFLICT);
  });

  it('enforces auth, turn order, move validity and finish', async () => {
    const { manager } = setup();
    const game = await manager.create('counter', { target: 4 });
    const ann = await manager.join(game.id, 'Ann');
    const ben = await manager.join(game.id, 'Ben');
    await rejects(moveNow(manager, game.id, ann.key, { add: 1 }), ErrorCode.CONFLICT); // still in lobby
    await manager.start(game.id, ann.key);

    // a key from a different game is useless here
    const other = await manager.create('counter');
    const intruder = await manager.join(other.id, 'Eve');
    await rejects(moveNow(manager, game.id, intruder.key, { add: 1 }), ErrorCode.UNAUTHORIZED);

    await rejects(moveNow(manager, game.id, ben.key, { add: 1 }), ErrorCode.NOT_YOUR_TURN);
    await rejects(moveNow(manager, game.id, ann.key, { add: 7 }), ErrorCode.INVALID_MOVE);

    await moveNow(manager, game.id, ann.key, { add: 3 });
    const end = await moveNow(manager, game.id, ben.key, { add: 1 });
    assert.equal(end.status, 'finished');
    assert.deepEqual(end.outcome, { winners: ['p2'] });
    assert.deepEqual(end.activePlayers, []);
    await rejects(moveNow(manager, game.id, ann.key, { add: 1 }), ErrorCode.CONFLICT);
  });

  it("a move for an earlier turn is rejected, even when it is that player's turn again", async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    const ben = await manager.join(game.id, 'Ben');
    const first = phaseOf(await manager.start(game.id, ann.key));

    const second = phaseOf(await manager.move(game.id, ann.key, { add: 1 }, first));
    await rejects(manager.move(game.id, ann.key, { add: 1 }, first), ErrorCode.CONFLICT); // sent twice
    const third = phaseOf(await manager.move(game.id, ben.key, { add: 1 }, second));
    await rejects(manager.move(game.id, ann.key, { add: 1 }, first), ErrorCode.CONFLICT); // Ann's turn again
    assert.equal(stateOf<CounterState>(await manager.move(game.id, ann.key, { add: 1 }, third)).count, 3);
  });

  it('saves nothing if the game returns an invalid phase', async () => {
    const broken = { ...counterGame, phase: (state: CounterState) => (state.count === 0 ? 0 : NaN) };
    const store = new MemoryStore();
    const manager = new GameManager({ registry: new GameRegistry().register(broken), store });
    const { id } = await manager.create('counter');
    const ann = await manager.join(id, 'Ann');
    await manager.join(id, 'Ben');
    await manager.start(id, ann.key);
    const before = await store.get(id);
    await assert.rejects(manager.move(id, ann.key, { add: 1 }, 0), /counter\.phase returned NaN/);
    assert.deepEqual(await store.get(id), before);
  });

  it('validates config and player names', async () => {
    const { manager } = setup();
    await rejects(manager.create('nope'), ErrorCode.INVALID_REQUEST);
    await rejects(manager.create('counter', { target: -1 }), ErrorCode.INVALID_REQUEST);
    const game = await manager.create('counter');
    await rejects(manager.join(game.id, ''), ErrorCode.INVALID_REQUEST);
    await rejects(manager.join(game.id, 42), ErrorCode.INVALID_REQUEST);
    await rejects(manager.join(game.id, 'x'.repeat(41)), ErrorCode.INVALID_REQUEST);
    await rejects(manager.get('missing'), ErrorCode.NOT_FOUND);
  });

  it("shows a game's settings to everyone, from the lobby on, with the defaults filled in", async () => {
    const { manager } = setup();
    const { id, config } = await manager.create('counter', { target: 3 });
    assert.deepEqual(config, { target: 3, turnTimeMs: null });
    const { key } = await manager.join(id, 'Ann');
    await manager.join(id, 'Ben');
    await manager.start(id, key);
    for (const view of [await manager.get(id), await manager.get(id, key)]) {
      assert.equal(view.status, 'active');
      assert.deepEqual(view.config, config);
    }
  });

  it('get() with a foreign key is rejected, not downgraded to spectator', async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    assert.equal((await manager.get(game.id, ann.key)).you, 'p1');
    assert.equal((await manager.get(game.id)).you, null);
    await rejects(manager.get(game.id, 'bogus'), ErrorCode.UNAUTHORIZED);
  });

  it('serializes concurrent operations on the same game', async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    const results = await Promise.allSettled(['A', 'B', 'C', 'D', 'E'].map((n) => manager.join(game.id, n)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
    const view = await manager.get(game.id);
    assert.deepEqual(
      view.players.map((p) => p.id),
      ['p1', 'p2', 'p3'],
    );
  });

  it('emits change events per game', async () => {
    const { manager } = setup();
    const game = await manager.create('counter');
    const versions: number[] = [];
    const off = manager.onChange(game.id, (v) => versions.push(v));
    await manager.join(game.id, 'Ann');
    await manager.join(game.id, 'Ben');
    off();
    await manager.join(game.id, 'Cat');
    assert.deepEqual(versions, [1, 2]);
  });
});

describe('legal moves', () => {
  it('sends each player their own, and nothing to spectators', async () => {
    const { manager } = setup();
    const { id } = await manager.create('counter', { target: 3 });
    const a = await manager.join(id, 'a');
    const b = await manager.join(id, 'b');
    assert.ok(!('legalMoves' in b.game)); // still a lobby
    const started = await manager.start(id, a.key);
    assert.ok(started.status === 'active');
    assert.deepEqual(started.legalMoves, [{ add: 1 }, { add: 2 }, { add: 3 }]);
    const theirs = await manager.get(id, b.key);
    assert.ok(theirs.status === 'active');
    assert.deepEqual(theirs.legalMoves, []);
    assert.ok(!('legalMoves' in (await manager.get(id))));

    const finished = await manager.move(id, a.key, started.legalMoves![2], started.phase);
    assert.ok(finished.status === 'finished');
    assert.deepEqual(finished.legalMoves, []);
  });

  it('leaves them out for games that do not list them', async () => {
    const { manager } = setup();
    const { id } = await manager.create('secret-pick');
    const a = await manager.join(id, 'a');
    await manager.join(id, 'b');
    const game = await manager.start(id, a.key);
    assert.ok(game.status === 'active' && !('legalMoves' in game));
  });
});

describe('a game whose legalMoves is wrong', () => {
  /** Anyone may move, and it's over after three moves. */
  const listing = (legalMoves: () => Json[]) =>
    defineGame<{ moves: number }, 'go'>({
      type: 'listing',
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: () => ({ moves: 0 }),
      parseMove: () => ok('go'),
      applyMove: (state) => ok({ moves: state.moves + 1 }),
      activePlayers: () => ['p1'],
      outcome: (state) => (state.moves >= 3 ? { draw: true } : null),
      legalMoves,
    });

  it('can still be played: the list is left out, and the error is logged', async () => {
    const broken: [string, () => unknown][] = [
      ['throws', () => assert.fail('oops')],
      ['not a list', () => 'go'],
      ['nothing', () => undefined],
      ['not JSON', () => [NaN]],
    ];
    for (const [name, legalMoves] of broken) {
      const { logger, entries } = captureLogger();
      const registry = new GameRegistry().register(listing(legalMoves as () => Json[]));
      const manager = new GameManager({ registry, logger });
      const { id } = await manager.create('listing');
      const { key, game } = await manager.join(id, 'a'); // starts the game
      assert.ok(game.status === 'active' && !('legalMoves' in game), name);
      const moved = await manager.move(id, key, 'go', game.phase);
      assert.deepEqual(stateOf(moved), { moves: 1 }, name);
      assert.ok(!('legalMoves' in (await manager.get(id, key))), name);
      const errors = entries.filter(({ level }) => level === LEVEL.error);
      assert.equal(errors.length, 3, name);
      assert.equal(errors[0]!.gameId, id);
    }
  });

  it('is not asked once the game is over', async () => {
    const manager = new GameManager({ registry: new GameRegistry().register(listing(() => ['go'])) });
    const { id } = await manager.create('listing');
    const joined = await manager.join(id, 'a');
    let { game } = joined;
    for (let i = 0; i < 3; i++) game = await manager.move(id, joined.key, 'go', phaseOf(game));
    assert.ok(game.status === 'finished');
    assert.deepEqual(game.legalMoves, []);
  });
});

describe('parseMove → applyMove', () => {
  it('applyMove only ever sees moves that parseMove accepted', async () => {
    const calls: { parse: unknown[][]; apply: unknown[][] } = { parse: [], apply: [] };
    const echo = defineGame<{ last: string | null }, { word: string }>({
      type: 'echo',
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: () => ({ last: null }),
      parseMove(input, state, player) {
        calls.parse.push([input, state, player]);
        const word = (input as { word?: unknown } | null)?.word;
        return typeof word === 'string' ? ok({ word: word.toUpperCase() }) : err('word must be a string');
      },
      applyMove(_state, move, player) {
        calls.apply.push([move, player]);
        return ok({ last: move.word });
      },
      activePlayers: () => ['p1'],
      outcome: () => null,
    });
    const manager = new GameManager({ registry: new GameRegistry().register(echo) });
    await rejects(manager.create('echo', { surprise: true }), ErrorCode.INVALID_REQUEST); // noConfig rejects config
    const game = await manager.create('echo');
    const { key } = await manager.join(game.id, 'Solo');

    await rejects(moveNow(manager, game.id, key, { word: 7 }), ErrorCode.INVALID_MOVE);
    assert.equal(calls.apply.length, 0);

    const view = await moveNow(manager, game.id, key, { word: 'hi' });
    assert.deepEqual(calls.parse.at(-1), [{ word: 'hi' }, { last: null }, 'p1']);
    assert.deepEqual(calls.apply, [[{ word: 'HI' }, 'p1']]); // the parsed value, not the raw input
    assert.deepEqual(stateOf(view), { last: 'HI' });
  });
});

describe('serialization', () => {
  it('records survive a full snapshot/restore and the game continues', async () => {
    const { manager, store, registry } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    const ben = await manager.join(game.id, 'Ben');
    await manager.start(game.id, ann.key);
    await moveNow(manager, game.id, ann.key, { add: 2 });

    const restored = new GameManager({ registry, store: MemoryStore.fromSnapshot(store.snapshot()) });
    const view = await moveNow(restored, game.id, ben.key, { add: 3 });
    assert.equal(stateOf<CounterState>(view).count, 5);
  });

  it('stores no state for lobby games, and always stores it once started', async () => {
    const { manager, store } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    await manager.join(game.id, 'Ben');
    const lobby = (await store.get(game.id))!;
    assert.equal(lobby.status, 'lobby');
    assert.ok(!('state' in lobby));

    await manager.start(game.id, ann.key);
    const started = (await store.get(game.id))!;
    assert.equal(started.status, 'active');
    assert.ok(started.state !== null && typeof started.state === 'object');
  });

  it('never stores raw keys', async () => {
    const { manager, store } = setup();
    const game = await manager.create('counter');
    const ann = await manager.join(game.id, 'Ann');
    assert.ok(!store.snapshot().includes(ann.key));
  });

  it('rejects a game that returns non-JSON state', async () => {
    const leaky = defineGame({
      type: 'leaky',
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: () => ({ when: new Date() as never }),
      parseMove: () => ok(null),
      applyMove: (s) => ok(s),
      activePlayers: () => ['p1'],
      outcome: () => null,
    });
    const manager = new GameManager({ registry: new GameRegistry().register(leaky) });
    const game = await manager.create('leaky');
    await assert.rejects(manager.join(game.id, 'Solo'), /Date object, which is not JSON/);
  });

  it('rejects state with array holes, which JSON would turn into nulls', () => {
    assert.throws(() => assertJson({ board: new Array(9) }), /\$\.board\[0\] is an empty array slot/);
    assertJson({ board: new Array(9).fill(null) });
  });

  it('rejects holes in nested arrays', () => {
    const board = [[null, null], new Array(2)];
    assert.throws(() => assertJson({ board }), /\$\.board\[1\]\[0\] is an empty array slot/);
    assertJson({ board: [[null, null], new Array(2).fill(null)] });
  });

  it("refuses to send a game's seed, whether in its view or its legal moves", async () => {
    const base = {
      minPlayers: 1,
      maxPlayers: 1,
      parseConfig: noConfig,
      setup: ({ seed }: { seed: string }) => ({ random: [`${seed}!`] }),
      parseMove: () => ok(null),
      applyMove: (state: { random: string[] }) => ok(state),
      activePlayers: () => ['p1'],
      outcome: () => null,
    };
    const registry = new GameRegistry()
      .register(defineGame({ ...base, type: 'no-view' }))
      .register(defineGame({ ...base, type: 'leaky-moves', view: () => null, legalMoves: ({ random }) => random }))
      .register(defineGame({ ...base, type: 'careful', view: () => null }));
    const store = new MemoryStore();
    const manager = new GameManager({ registry, store });
    for (const type of ['no-view', 'leaky-moves']) {
      const { id } = await manager.create(type); // a lobby has no state, so there is nothing to leak yet
      const { seed } = (await store.get(id))!;
      await assert.rejects(manager.join(id, 'Ann'), (err: Error) => {
        assert.match(err.message, new RegExp(`${type} would show its seed`));
        return !err.message.includes(seed);
      });
      if (type === 'no-view') await assert.rejects(manager.get(id), /would show its seed/); // spectators too
    }
    const { id } = await manager.create('careful');
    assert.equal((await manager.join(id, 'Ann')).game.status, 'active');
  });

  // `waiting` lists who the game waits for; a move replaces it.
  type WaitingState = { waiting: string[]; at: number | null };
  const waitingGame = defineGame<WaitingState, string[], WaitingState>({
    type: 'waiting',
    minPlayers: 1,
    maxPlayers: 1,
    parseConfig: (input) => ok(input as WaitingState),
    setup: ({ config }) => config,
    parseMove: (input) => ok(input as string[]),
    applyMove: (state, waiting) => ok({ ...state, waiting }),
    activePlayers: (state) => state.waiting,
    outcome: () => null,
    deadline: (state) => state.at,
    onDeadline: () => ({ waiting: [], at: null }),
  });
  const startWaiting = async (config: WaitingState, now = () => new Date(0)) => {
    const store = new MemoryStore();
    const manager = new GameManager({ registry: new GameRegistry().register(waitingGame), store, now });
    const { id } = await manager.create('waiting', config);
    return { manager, store, id, join: () => manager.join(id, 'Solo') };
  };

  it('refuses a change that leaves a game waiting for nobody, and saves nothing', async () => {
    for (const at of [null, 1000]) {
      // Having a deadline makes no difference.
      const unstartable = await startWaiting({ waiting: [], at });
      await assert.rejects(unstartable.join(), /activePlayers names no player/);
      assert.equal((await unstartable.manager.get(unstartable.id)).status, 'lobby');
    }

    const { manager, id, join } = await startWaiting({ waiting: ['p1'], at: null });
    const { key } = await join();
    for (const waiting of [[], ['p9']]) {
      const before = await manager.get(id);
      await assert.rejects(moveNow(manager, id, key, waiting), /activePlayers names no player/);
      assert.equal((await manager.get(id)).version, before.version);
    }
    await moveNow(manager, id, key, ['p1']); // the player can still make a different move
  });

  it('refuses a deadline that leaves a game waiting for nobody', async (t) => {
    let now = 0;
    const { manager, id, join } = await startWaiting({ waiting: ['p1'], at: 1000 }, () => new Date(now));
    t.after(() => manager.close());
    const { key } = await join();
    now = 1000;
    await assert.rejects(moveNow(manager, id, key, ['p1']), /activePlayers names no player/);
    assert.equal((await manager.get(id)).deadline, 1000);
  });
});

describe('moves out of turn', () => {
  // Only the player on turn can pass, but anyone can resign. The phase counts passes, as chess would count moves.
  const resignable = defineGame<{ passes: number; resigned: string | null }, 'pass' | 'resign'>({
    type: 'resignable',
    minPlayers: 2,
    maxPlayers: 2,
    parseConfig: noConfig,
    setup: () => ({ passes: 0, resigned: null }),
    parseMove(input, state, player) {
      if (input === 'resign') return ok('resign');
      if (player !== `p${(state.passes % 2) + 1}`) return notYourTurn();
      return input === 'pass' ? ok('pass') : err('Move must be "pass" or "resign"');
    },
    applyMove: (state, move, player) =>
      ok(move === 'resign' ? { ...state, resigned: player } : { ...state, passes: state.passes + 1 }),
    phase: (state) => state.passes,
    activePlayers: (state) => [`p${(state.passes % 2) + 1}`],
    outcome: (state) => (state.resigned ? { winners: [state.resigned === 'p1' ? 'p2' : 'p1'] } : null),
  });

  it('leaves it to the game which moves a player may make when it is not their turn', async () => {
    const manager = new GameManager({ registry: new GameRegistry().register(resignable) });
    const { id } = await manager.create('resignable');
    await manager.join(id, 'Ann');
    const ben = await manager.join(id, 'Ben');
    assert.deepEqual(ben.game.activePlayers, ['p1']);

    await rejects(manager.move(id, ben.key, 'pass', 0), ErrorCode.NOT_YOUR_TURN);
    const end = await manager.move(id, ben.key, 'resign', 0);
    assert.deepEqual(end.outcome, { winners: ['p1'] });
  });

  it('reports any other error code from a game as an invalid move', async () => {
    for (const code of [ErrorCode.UNAUTHORIZED, 'MADE_UP']) {
      const failure = { ok: false, error: 'no', code: code as typeof ErrorCode.NOT_YOUR_TURN } as const;
      for (const broken of [{ parseMove: () => failure }, { applyMove: () => failure }]) {
        const manager = new GameManager({ registry: new GameRegistry().register({ ...resignable, ...broken }) });
        const { id } = await manager.create('resignable');
        const ann = await manager.join(id, 'Ann');
        await manager.join(id, 'Ben');
        await rejects(manager.move(id, ann.key, 'pass', 0), ErrorCode.INVALID_MOVE);
      }
    }
  });
});

describe('simultaneous moves (secret-pick)', () => {
  async function startSecretPick(rounds = 2) {
    const { manager } = setup();
    const game = await manager.create('secret-pick', { rounds });
    const ann = await manager.join(game.id, 'Ann');
    const ben = await manager.join(game.id, 'Ben');
    await manager.start(game.id, ann.key);
    return { manager, gameId: game.id, ann, ben };
  }

  it('lets every player act, hides pending picks, resolves on last commit', async () => {
    const { manager, gameId, ann, ben } = await startSecretPick();
    assert.deepEqual((await manager.get(gameId)).activePlayers, ['p1', 'p2']);

    const afterAnn = await moveNow(manager, gameId, ann.key, { pick: 7 });
    assert.deepEqual(afterAnn.activePlayers, ['p2']);
    assert.deepEqual(stateOf<SecretPickState>(afterAnn).pending, { p1: 7 }); // Ann sees her own pick

    // Ben and spectators know Ann committed, but not what she picked.
    assert.deepEqual(stateOf<SecretPickState>(await manager.get(gameId, ben.key)).pending, { p1: null });
    assert.deepEqual(stateOf<SecretPickState>(await manager.get(gameId)).pending, { p1: null });

    await rejects(moveNow(manager, gameId, ann.key, { pick: 3 }), ErrorCode.NOT_YOUR_TURN); // no double-submit

    const resolved = await moveNow(manager, gameId, ben.key, { pick: 5 });
    const state = stateOf<SecretPickState>(resolved);
    assert.deepEqual(state.pending, {});
    assert.deepEqual(state.history, [{ p1: 7, p2: 5 }]);
    assert.deepEqual(state.scores, { p1: 1, p2: 0 });
    assert.deepEqual(resolved.activePlayers, ['p1', 'p2']); // next round
    assert.equal(resolved.status, 'active');
  });

  it('finishes after the last round', async () => {
    const { manager, gameId, ann, ben } = await startSecretPick(1);
    await moveNow(manager, gameId, ben.key, { pick: 9 });
    const end = await moveNow(manager, gameId, ann.key, { pick: 2 });
    assert.equal(end.status, 'finished');
    assert.deepEqual(end.outcome, { winners: ['p2'] });
  });

  it("players choosing from the same view don't conflict, but a pick for a resolved round is rejected", async () => {
    const { manager, gameId, ann, ben } = await startSecretPick();
    const round1 = phaseOf(await manager.get(gameId));
    await Promise.all([
      manager.move(gameId, ann.key, { pick: 4 }, round1),
      manager.move(gameId, ben.key, { pick: 6 }, round1),
    ]);
    await rejects(manager.move(gameId, ann.key, { pick: 9 }, round1), ErrorCode.CONFLICT);
    const state = stateOf<SecretPickState>(await manager.get(gameId));
    assert.deepEqual(state.history, [{ p1: 4, p2: 6 }]);
    assert.deepEqual(state.pending, {}); // not counted for round 2
  });
});

describe('the move log', () => {
  /** One player moves as often as they like. */
  const endlessGame = defineGame<{ count: number }, { n: number }>({
    type: 'endless',
    minPlayers: 1,
    maxPlayers: 1,
    parseConfig: noConfig,
    setup: () => ({ count: 0 }),
    parseMove: (input) => ok({ n: (input as { n: number }).n }),
    applyMove: ({ count }) => ok({ count: count + 1 }),
    activePlayers: () => ['p1'],
    outcome: () => null,
  });

  async function start() {
    const store = new MemoryStore();
    const manager = new GameManager({ registry: new GameRegistry().register(endlessGame), store });
    const { id } = await manager.create('endless');
    const { key } = await manager.join(id, 'Solo');
    return { store, manager, id, key };
  }

  it('saves the move as the game parsed it, without anything else the client sent', async () => {
    const { store, manager, id, key } = await start();
    await moveNow(manager, id, key, { n: 7, padding: 'x'.repeat(10_000) });
    const { moves } = (await store.get(id))!;
    assert.deepEqual(
      moves.map(({ player, move }) => [player, move]),
      [['p1', { n: 7 }]],
    );
  });

  it('rejects a game whose parseMove returns something other than JSON, and saves nothing', async () => {
    const store = new MemoryStore();
    const leaky = { ...endlessGame, parseMove: () => ok({ n: new Date() as never }) };
    const manager = new GameManager({ registry: new GameRegistry().register(leaky), store });
    const { id } = await manager.create('endless');
    const { key } = await manager.join(id, 'Solo');
    const before = await store.get(id);
    await assert.rejects(moveNow(manager, id, key, { n: 1 }), /parseMove\).*Date object, which is not JSON/);
    assert.deepEqual(await store.get(id), before);
  });

  it('keeps only the latest 1,000 moves, while the game goes on', async () => {
    const { store, manager, id, key } = await start();
    for (let i = 1; i <= 1005; i++) await moveNow(manager, id, key, { n: i });
    const { moves } = (await store.get(id))!;
    assert.equal(moves.length, 1000);
    assert.deepEqual(moves[0]!.move, { n: 6 });
    assert.deepEqual(moves.at(-1)!.move, { n: 1005 });
    assert.deepEqual(stateOf(await manager.get(id)), { count: 1005 });
  });
});
