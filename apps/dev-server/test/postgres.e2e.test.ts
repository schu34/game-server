/**
 * Runs the real server process against a real Postgres, given by TEST_DATABASE_URL (`pnpm run db:up` starts
 * one), in a schema of its own that is dropped at the end.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { GameServer } from '@gs/client';
import type { TicTacToeMove, TicTacToeState } from '@gs/game-tic-tac-toe';
import type { TwoThirdsGame } from '@gs/game-two-thirds';
import type { Json, SimultaneousView } from '@gs/sdk';
import { Client } from 'pg';
import { moveNow } from '#test/move-now.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));

const url = process.env.TEST_DATABASE_URL;
if (url) {
  testRestarts(url);
} else if (process.env.CI) {
  throw new Error('TEST_DATABASE_URL must be set in CI, so that these tests are never skipped there');
} else {
  describe('dev server with Postgres', { skip: 'set TEST_DATABASE_URL to run (see README)' }, () => {});
}

function testRestarts(testUrl: string): void {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: testUrl });
  const databaseUrl = new URL(testUrl);
  databaseUrl.searchParams.set('options', `-c search_path=${schema}`);
  const children: ChildProcess[] = [];

  function run(databaseUrl: string): ChildProcess {
    const env = { ...process.env, STORE: 'postgres', DATABASE_URL: databaseUrl, PORT: '0', LOG_LEVEL: 'info' };
    const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child);
    return child;
  }

  async function start() {
    const child = run(databaseUrl.href);
    for await (const line of createInterface({ input: child.stdout! })) {
      const log = JSON.parse(line) as { port?: number; store?: string };
      if (log.port === undefined) continue;
      assert.equal(log.store, 'postgres');
      child.stdout!.resume(); // keep reading, so that the server never blocks on a full pipe
      return { child, games: new GameServer(`http://localhost:${log.port}`) };
    }
    throw new Error('The server stopped before it was listening');
  }

  async function stop(child: ChildProcess): Promise<void> {
    child.kill('SIGTERM');
    const [code] = (await once(child, 'exit')) as [number | null];
    assert.equal(code, 0, 'the server should shut down cleanly');
  }

  before(async () => {
    await admin.connect();
    await admin.query(`create schema ${schema}`);
  });
  after(async () => {
    for (const child of children) child.kill('SIGKILL'); // any that a failed test left behind
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  });

  describe('dev server with Postgres', { timeout: 20_000 }, () => {
    it('carries on a game after a restart, with the same player keys', async () => {
      const first = await start();
      const { id } = await first.games.create('tic-tac-toe');
      const x = await first.games.join<TicTacToeState, TicTacToeMove>(id, 'Xavier');
      const o = await first.games.join<TicTacToeState, TicTacToeMove>(id, 'Olive');
      await moveNow(x, { cell: 0 });
      const before = await moveNow(o, { cell: 3 });
      await stop(first.child);

      const second = await start();
      const x2 = second.games.session<TicTacToeState, TicTacToeMove>(id, x.seat);
      const o2 = second.games.session<TicTacToeState, TicTacToeMove>(id, o.seat);
      assert.ok(before.status === 'active');
      assert.deepEqual({ ...(await o2.get())!, now: before.now }, before); // the same, but read later
      await moveNow(x2, { cell: 1 });
      await moveNow(o2, { cell: 4 });
      assert.equal((await moveNow(x2, { cell: 2 })).status, 'finished');
      await stop(second.child);
    });

    it('applies a deadline that passed while the server was down', async () => {
      const first = await start();
      const { id } = await first.games.create('two-thirds', { rounds: 1, roundTimeMs: 1_000 });
      await first.games.join(id, 'Ann');
      const session = await first.games.join(id, 'Bob');
      const { deadline } = await session.start();
      await stop(first.child);
      assert.ok(Date.now() < deadline!, 'the server should have stopped before the deadline, or this proves nothing');
      await sleep(deadline! - Date.now());

      const second = await start();
      const game = second.games.spectate(id);
      while ((await game.get())!.status !== 'finished') await sleep(10); // the suite's timeout ends a failing wait
      await stop(second.child);
    });

    it('accepts decisions made at the same time through different servers', async () => {
      const servers = [await start(), await start()];
      const { id } = await servers[0]!.games.create('two-thirds', { rounds: 1 });
      const players = [];
      for (let i = 0; i < 4; i++) {
        const { seat } = await servers[0]!.games.join(id, `Player ${i + 1}`);
        players.push(servers[i % 2]!.games.session<Json, { guess: number }>(id, seat));
      }
      const seen = await players[0]!.start();
      assert.ok(seen.status === 'active');
      await Promise.all(players.map((player, i) => player.move({ guess: 10 + i }, seen.phase)));

      const end = (await players[0]!.get())!;
      assert.ok(end.status === 'finished');
      const { game } = end.state as SimultaneousView<number> & { game: TwoThirdsGame };
      assert.deepEqual(game.history[0]!.guesses, { p1: 10, p2: 11, p3: 12, p4: 13 });
      for (const { child } of servers) await stop(child);
    });

    it('refuses to start without its database, or with a wrong password', async () => {
      const wrongPassword = new URL(databaseUrl);
      wrongPassword.password = 'wrong';
      for (const url of ['postgres://postgres@127.0.0.1:1/none', wrongPassword.href]) {
        const [code] = (await once(run(url), 'exit')) as [number | null];
        assert.equal(code, 1);
      }
    });
  });
}
