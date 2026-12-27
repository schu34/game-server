import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { GameView, Json, SimultaneousView } from '@gs/sdk';
import { GameClientError, GameServer, type PlayerSession } from '@gs/client';
import type { TwoThirdsGame } from '@gs/game-two-thirds';
import { buildServer } from '../src/app.ts';
import { moveNow } from './move-now.ts';

const { server, manager } = buildServer();
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => {
  manager.close();
  server.closeAllConnections();
  server.close();
});

type View = SimultaneousView<number> & { game: TwoThirdsGame };
/** What a client sends; the game parses it into a plain number. */
type Guess = { guess: number };
type Player = PlayerSession<View, Guess>;
const sim = (game: GameView<View>): View => {
  assert.ok(game.status !== 'lobby', `expected a started game, got status ${game.status}`);
  return game.state;
};

/** Subscribe as a spectator, recording every view; `until` waits for a matching one. */
async function spectate(gameId: string) {
  const seen: GameView<View>[] = [];
  const waiters: { predicate: (g: GameView<View>) => boolean; resolve: (g: GameView<View>) => void }[] = [];
  const sub = await new GameServer(base).spectate<View>(gameId).subscribe((game) => {
    seen.push(game);
    for (const w of [...waiters]) {
      if (w.predicate(game)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(game);
      }
    }
  });
  return {
    seen,
    close: () => sub.close(),
    until: (predicate: (g: GameView<View>) => boolean) =>
      new Promise<GameView<View>>((resolve) => {
        const hit = seen.find(predicate);
        if (hit) resolve(hit);
        else waiters.push({ predicate, resolve });
      }),
  };
}

async function newGame(playerCount: number, config: Json) {
  const games = new GameServer(base);
  const game = await games.create('two-thirds', config);
  const players: Player[] = [];
  for (let i = 0; i < playerCount; i++) players.push(await games.join<View, Guess>(game.id, `Player ${i + 1}`));
  await players[0]!.start();
  return { id: game.id, players };
}

describe('two-thirds end to end (simultaneous decisions over HTTP + SSE)', () => {
  it('accepts every decision when all players choose from the same view', async () => {
    const { players } = await newGame(5, { rounds: 3 });
    for (const round of [1, 2, 3]) {
      const seen = (await players[0]!.get())!;
      assert.ok(seen.status === 'active');
      // Not moveNow: it looks again before each move, so it would hide players blocking each other.
      await Promise.all(players.map((player, i) => player.move({ guess: round * 10 + i }, seen.phase)));
      const { guesses } = sim((await players[0]!.get())!).game.history.at(-1)!;
      assert.deepEqual(guesses, Object.fromEntries(players.map((_, i) => [`p${i + 1}`, round * 10 + i])));
    }
    assert.equal((await players[0]!.get())!.status, 'finished');
  });

  it('collects decisions in any order, keeps them hidden, and resolves when all are in', async (t) => {
    const { id, players } = await newGame(5, { rounds: 2 });
    const [p1, p2, p3, p4, p5] = players as [Player, Player, Player, Player, Player];
    const spectator = await spectate(id);
    t.after(() => spectator.close()); // even if the test fails: an open stream would keep the run from ending

    const started = (await p1.get())!;
    assert.deepEqual(started.activePlayers, ['p1', 'p2', 'p3', 'p4', 'p5']);
    assert.equal(started.deadline, null); // no timer configured

    // Round 1: arbitrary order, and p3 changes their mind.
    await moveNow(p4, { guess: 77 });
    await moveNow(p3, { guess: 99 });
    await moveNow(p3, { guess: 33 });
    await moveNow(p1, { guess: 11 });

    const mine = sim((await p3.get())!);
    assert.equal(mine.yourDecision, 33);
    assert.deepEqual(mine.decided, ['p1', 'p3', 'p4']);
    assert.deepEqual(mine.waitingOn, ['p2', 'p5']);
    const theirs = sim((await p2.get())!);
    assert.equal(theirs.yourDecision, null);

    await rejects(moveNow(p1, { guess: 500 }), 400);
    await moveNow(p5, { guess: 50 });
    const round1 = (await p3.get())!;
    assert.ok(round1.status === 'active');
    await moveNow(p2, { guess: 0 }); // last one in → resolves
    await rejects(p3.move({ guess: 34 }, round1.phase), 409); // a change of mind that arrives too late
    assert.equal(sim((await p3.get())!).yourDecision, null); // and isn't a guess for round 2

    const afterRound1 = await spectator.until((g) => sim(g).round === 2);
    const [result] = sim(afterRound1).game.history;
    assert.deepEqual(result!.guesses, { p1: 11, p2: 0, p3: 33, p4: 77, p5: 50 });
    // avg 34.2, target 22.8 → p3 (33) is 10.2 away, p1 (11) is 11.8 away
    assert.deepEqual(result!.winners, ['p3']);

    // While round 1 was open, spectators never saw any pending guess.
    for (const view of spectator.seen.filter((g) => sim(g).round === 1)) {
      assert.equal(sim(view).yourDecision, null);
      assert.deepEqual(sim(view).game.history, []);
      const pendingValues = [11, 33, 50, 77, 99];
      const text = JSON.stringify(sim(view));
      for (const v of pendingValues) assert.ok(!new RegExp(`\\b${v}\\b`).test(text), `leaked ${v}: ${text}`);
    }

    // Round 2 → game over.
    for (const [client, guess] of [
      [p1, 20],
      [p2, 20],
      [p3, 90],
      [p4, 90],
      [p5, 90],
    ] as const)
      await moveNow(client, { guess });
    const final = await spectator.until((g) => g.status === 'finished');
    assert.deepEqual(final.activePlayers, []);
    assert.ok(final.outcome && 'winners' in final.outcome);
  });

  it('a round timer resolves the round with whoever decided', async (t) => {
    // The clock only moves when told to, so a slow machine can't end the round before the players have guessed.
    // `setTimeout` stays real: the HTTP server calls it without a delay, which Node's mock can't handle. The server
    // checks the clock when a timer fires, and sets a new one if it's too early.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const roundTimeMs = 150;
    const { id, players } = await newGame(3, { rounds: 1, roundTimeMs });
    const spectator = await spectate(id);
    t.after(() => spectator.close()); // even if the test fails: an open stream would keep the run from ending

    const started = (await players[0]!.get())!;
    assert.ok(started.deadline !== null && started.deadline > Date.now());
    assert.equal(sim(started).roundDeadline, started.deadline);

    await moveNow(players[0]!, { guess: 30 });
    await moveNow(players[1]!, { guess: 60 });
    // players[2] never guesses

    t.mock.timers.tick(roundTimeMs - 1);
    assert.equal((await players[0]!.get())!.status, 'active'); // there is still time
    t.mock.timers.tick(1);
    const final = await spectator.until((g) => g.status === 'finished');
    const [result] = sim(final).game.history;
    assert.deepEqual(result!.missing, ['p3']);
    assert.deepEqual(result!.guesses, { p1: 30, p2: 60 });
    assert.deepEqual(final.outcome, { winners: ['p1'] });
    assert.equal(final.deadline, null);
    await rejects(moveNow(players[2]!, { guess: 1 }), 409); // too late
  });
});

function rejects(promise: Promise<unknown>, status: number) {
  return assert.rejects(promise, (error: unknown) => error instanceof GameClientError && error.status === status);
}
