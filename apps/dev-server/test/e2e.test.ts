import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GameView } from '@gs/sdk';
import { GameClientError, type GameServer, type PlayerSession } from '@gs/client';
import type { TicTacToeMove, TicTacToeState } from '@gs/game-tic-tac-toe';
import { moveNow } from '#test/move-now.ts';
import { useTestServer } from '#test/test-server.ts';

const { server, connect } = useTestServer();

const join = (games: GameServer, gameId: string, name: string): Promise<PlayerSession<TicTacToeState, TicTacToeMove>> =>
  games.join<TicTacToeState, TicTacToeMove>(gameId, name);

function rejectsWith(promise: Promise<unknown>, status: number) {
  return assert.rejects(promise, (error: unknown) => error instanceof GameClientError && error.status === status);
}

describe('tic-tac-toe end to end over HTTP + SSE', () => {
  it('plays a full game; spectators see every state; outsiders are rejected', async (t) => {
    const games = connect();

    assert.ok((await games.gameTypes()).some(({ type }) => type === 'tic-tac-toe'));

    const game = await games.create('tic-tac-toe');
    const seen: GameView[] = [];
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    const sub = await games.spectate<TicTacToeState>(game.id).subscribe((view) => {
      seen.push(view);
      if (view.status === 'finished') finished();
    });
    t.after(() => sub.close()); // even if the test fails: an open stream would keep the run from ending

    const x = await join(games, game.id, 'Xavier');
    const o = await join(games, game.id, 'Olive');
    const started = (await o.get())!;
    assert.ok(started.status === 'active'); // full → auto-started

    // An outsider: a real key, but for a different game. And a made-up key.
    const otherGame = await games.create('tic-tac-toe');
    const mallory = await join(games, otherGame.id, 'Mallory');
    await rejectsWith(
      games.session<TicTacToeState, TicTacToeMove>(game.id, mallory.seat).move({ cell: 0 }, started.phase),
      401,
    );
    await rejectsWith(
      games
        .session<TicTacToeState, TicTacToeMove>(game.id, { playerId: 'p1', key: 'nope' })
        .move({ cell: 0 }, started.phase),
      401,
    );

    await rejectsWith(moveNow(o, { cell: 0 }), 403); // X goes first
    await moveNow(x, { cell: 0 });
    await rejectsWith(moveNow(o, { cell: 0 }), 400); // taken
    await moveNow(o, { cell: 3 });
    await moveNow(x, { cell: 1 });
    await moveNow(o, { cell: 4 });
    const final = await moveNow(x, { cell: 2 });

    assert.equal(final.status, 'finished');
    assert.deepEqual(final.outcome, { winners: [x.playerId] });
    assert.deepEqual(final.state.board, ['X', 'X', 'X', 'O', 'O', null, null, null, null]); // typed: no cast

    await done;
    sub.close();
    await sub.done;
    // lobby(0), join(1), join+start(2), 5 moves → 7. SSE may coalesce rapid changes,
    // but it must start from the current state, never go backwards, and end on the final state.
    const versions = seen.map((v) => v.version);
    assert.equal(versions[0], 0);
    assert.equal(versions.at(-1), 7);
    assert.ok(
      versions.every((v, i) => i === 0 || v > versions[i - 1]!),
      `out of order: ${versions}`,
    );
    assert.ok(seen.every((v) => v.you === null));
  });

  it('a player who runs out of time loses, and both players are told', async (t) => {
    // The clock only moves when told to, so a slow machine can't make X late. `setTimeout` stays real: see the
    // round timer test in two-thirds.e2e.test.ts.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const playerTimeMs = 200;
    const games = connect();
    const game = await games.create('tic-tac-toe', { playerTimeMs });
    const x = await join(games, game.id, 'Xavier');
    const o = await join(games, game.id, 'Olive');
    const seen: GameView<TicTacToeState>[][] = [[], []];
    const subs = await Promise.all([x, o].map((player, i) => player.subscribe((view) => seen[i]!.push(view))));
    try {
      const { deadline } = await moveNow(x, { cell: 4 });
      assert.ok(deadline !== null && deadline > Date.now());
      t.mock.timers.tick(playerTimeMs - 1);
      assert.equal((await o.get())!.status, 'active'); // there is still time
      t.mock.timers.tick(1);

      const isOver = () => seen.every((views) => views.at(-1)?.status === 'finished');
      const giveUpAt = performance.now() + 5_000; // real time, unlike `Date`
      while (!isOver() && performance.now() < giveUpAt) await new Promise((r) => setTimeout(r, 10));
      for (const view of seen.map((views) => views.at(-1)!)) {
        assert.ok(view.status === 'finished');
        assert.deepEqual(view.outcome, { winners: ['p1'] });
        assert.deepEqual(view.state.forfeit, { player: 'p2', reason: 'timedOut' });
      }
    } finally {
      for (const sub of subs) sub.close();
    }
    await rejectsWith(moveNow(o, { cell: 0 }), 409);
  });

  it('a player can resign when it is not their turn', async () => {
    const games = connect();
    const game = await games.create('tic-tac-toe');
    await join(games, game.id, 'Xavier');
    const o = await join(games, game.id, 'Olive');
    const view = (await o.get())!;
    assert.ok(view.status === 'active');
    assert.deepEqual(view.legalMoves, [{ resign: true }]);
    const final = await o.move({ resign: true }, view.phase);
    assert.equal(final.status, 'finished');
    assert.deepEqual(final.outcome, { winners: ['p1'] });
  });

  it("a player's stream carries their own view and survives dropped connections", async () => {
    const games = connect();
    const game = await games.create('tic-tac-toe');
    const x = await join(games, game.id, 'Xavier');
    await join(games, game.id, 'Olive');

    const seen: GameView<TicTacToeState>[] = [];
    const errors: Error[] = [];
    const waiters: [number, () => void][] = [];
    const sub = await x.subscribe(
      (view) => {
        seen.push(view);
        for (const [version, resolve] of waiters) if (view.version >= version) resolve();
      },
      { retryMs: 20, onError: (e) => errors.push(e) },
    );
    const reach = (version: number) =>
      seen.some((v) => v.version >= version) ? Promise.resolve() : new Promise<void>((r) => waiters.push([version, r]));

    try {
      await reach(2);
      assert.equal(seen.at(-1)!.you, x.playerId);

      server.closeAllConnections(); // drop every open stream (and idle keep-alive sockets)
      await new Promise((r) => setTimeout(r, 50)); // let fetch notice its pooled sockets are gone
      await moveNow(x, { cell: 4 });
      await reach(3);
      assert.ok(errors.length > 0, 'the drop is reported');
      assert.equal(seen.at(-1)!.you, x.playerId);
      const versions = seen.map((v) => v.version);
      assert.deepEqual(
        versions,
        [...new Set(versions)].sort((a, b) => a - b),
        `repeated or out of order: ${versions}`,
      );
    } finally {
      sub.close();
      await sub.done;
    }
  });

  it('subscribing to a missing game rejects', async () => {
    const games = connect();
    await rejectsWith(
      games.spectate('missing').subscribe(() => {}),
      404,
    );
  });
});
