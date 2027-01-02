import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorCode, type ErrorResponse, type GameView } from '@gs/sdk';
import { createGameApp, createGameServer, GameManager, GameRegistry, MemoryStore } from '#src/index.ts';
import { counterGame, secretPickGame, type SecretPickState } from '#test/fixtures/games.ts';
import { LEVEL, captureLogger } from '#test/fixtures/logger.ts';

const { logger, entries } = captureLogger();
const { server } = createGameServer({
  registry: new GameRegistry().register(counterGame).register(secretPickGame),
  logger,
});
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

async function call(method: string, path: string, { body, key }: { body?: unknown; key?: string } = {}) {
  const headers: Record<string, string> = {};
  if (key) headers.authorization = `Bearer ${key}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Minimal SSE reader for tests. */
async function openStream(path: string, key?: string) {
  const controller = new AbortController();
  const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  const res = await fetch(base + path, { signal: controller.signal, headers });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    status: res.status,
    headers: res.headers,
    async next(): Promise<{ id: string; data: GameView }> {
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (block.startsWith(':')) continue;
          const fields = Object.fromEntries(
            block.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]),
          );
          return { id: fields.id!, data: JSON.parse(fields.data!) };
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += value;
      }
    },
    close: () => controller.abort(),
  };
}

async function newCounterGame() {
  const created = await call('POST', '/games', { body: { type: 'counter', config: { target: 5 } } });
  const id = created.body.id as string;
  const ann = (await call('POST', `/games/${id}/players`, { body: { name: 'Ann' } })).body;
  const ben = (await call('POST', `/games/${id}/players`, { body: { name: 'Ben' } })).body;
  return { id, ann, ben, created };
}

/** Make a move as a player who has just looked at the game. */
async function moveNow(id: string, key: string, move: unknown) {
  const { phase } = (await call('GET', `/games/${id}`)).body;
  return call('POST', `/games/${id}/moves`, { body: { move, expectedPhase: phase }, key });
}

describe('HTTP API', () => {
  it('lists game types, with the options of games that describe them', async () => {
    const { status, body } = await call('GET', '/game-types');
    assert.equal(status, 200);
    assert.deepEqual(body.gameTypes, [
      { type: 'counter', minPlayers: 2, maxPlayers: 3 },
      {
        type: 'secret-pick',
        minPlayers: 2,
        maxPlayers: 4,
        options: { rounds: { type: 'integer', label: 'Rounds', min: 1, max: 9, default: 2 } },
      },
    ]);
  });

  it('plays a full game with correct status codes', async () => {
    const { id, ann, ben, created } = await newCounterGame();
    assert.equal(created.status, 201);
    assert.match(ann.key, /^[\w-]{43}$/);

    assert.equal((await call('POST', `/games/${id}/start`)).status, 401);
    const started = await call('POST', `/games/${id}/start`, { key: ann.key });
    assert.equal(started.status, 200);
    const expectedPhase = started.body.phase as number;

    const anonymous = await call('POST', `/games/${id}/moves`, { body: { move: { add: 1 }, expectedPhase } });
    assert.equal(anonymous.status, 401);
    assert.equal((await moveNow(id, 'wrong', { add: 1 })).status, 401);
    assert.equal((await moveNow(id, ben.key, { add: 1 })).status, 403);
    const invalid = await moveNow(id, ann.key, { add: 9 });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, ErrorCode.INVALID_MOVE);

    for (const phase of [undefined, null, String(expectedPhase), expectedPhase + 0.5]) {
      const body = { move: { add: 1 }, expectedPhase: phase };
      const unclear = await call('POST', `/games/${id}/moves`, { body, key: ann.key });
      assert.equal(unclear.status, 400);
      assert.match(unclear.body.error.message, /"expectedPhase" is required/);
    }
    const stale = await call('POST', `/games/${id}/moves`, {
      body: { move: { add: 1 }, expectedPhase: expectedPhase - 1 },
      key: ann.key,
    });
    assert.equal(stale.status, 409);

    await moveNow(id, ann.key, { add: 3 });
    const win = await moveNow(id, ben.key, { add: 2 });
    assert.equal(win.status, 200);
    assert.equal(win.body.status, 'finished');
    assert.deepEqual(win.body.outcome, { winners: ['p2'] });
    assert.equal((await moveNow(id, ann.key, { add: 1 })).status, 409);
  });

  it('GET supports ?since= for cheap polling', async () => {
    const { id } = await newCounterGame();
    const current = (await call('GET', `/games/${id}`)).body as GameView;
    assert.deepEqual((await call('GET', `/games/${id}?since=${current.version}`)).body, {
      unchanged: true,
      version: current.version,
    });
    assert.equal((await call('GET', `/games/${id}?since=${current.version - 1}`)).body.id, id);
  });

  it('never exposes key hashes, seeds or the move log', async () => {
    const { id, ann } = await newCounterGame();
    await call('POST', `/games/${id}/start`, { key: ann.key });
    await moveNow(id, ann.key, { add: 1 });
    const { body } = await call('GET', `/games/${id}`, { key: ann.key });
    const text = JSON.stringify(body);
    for (const secret of ['keyHash', 'seed', 'moves']) assert.ok(!text.includes(secret), `leaked ${secret}`);
  });

  it('returns clean errors for bad requests', async () => {
    assert.equal((await call('GET', '/nope')).status, 404);
    assert.equal((await call('DELETE', '/games')).status, 405);
    assert.equal((await call('GET', '/games/missing')).status, 404);
    assert.equal((await call('POST', '/games', { body: '{not json' })).status, 400);
    assert.equal((await call('POST', '/games', { body: [] })).status, 400);
    assert.equal((await call('POST', '/games', { body: { type: 'nope' } })).status, 400);
    const big = await call('POST', '/games', { body: { type: 'counter', pad: 'x'.repeat(70_000) } });
    assert.equal(big.status, 400);
  });

  it('answers CORS preflight', async () => {
    const res = await fetch(`${base}/games`, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/);
  });
});

describe('SSE', () => {
  it('sends current state on connect, then each change', async () => {
    const { id, ann } = await newCounterGame();
    const stream = await openStream(`/games/${id}/events`);
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);

    const first = await stream.next();
    assert.equal(first.data.status, 'lobby');
    assert.equal(first.id, String(first.data.version));

    await call('POST', `/games/${id}/start`, { key: ann.key });
    const second = await stream.next();
    assert.equal(second.data.status, 'active');
    assert.equal(second.data.you, null);
    stream.close();
  });

  it('404s for unknown games', async () => {
    const res = await fetch(`${base}/games/missing/events`);
    assert.equal(res.status, 404);
    await res.body?.cancel();
  });

  it("with a key, streams that player's own view", async () => {
    const created = (await call('POST', '/games', { body: { type: 'secret-pick', config: { rounds: 1 } } })).body;
    const ann = (await call('POST', `/games/${created.id}/players`, { body: { name: 'Ann' } })).body;
    const ben = (await call('POST', `/games/${created.id}/players`, { body: { name: 'Ben' } })).body;
    await call('POST', `/games/${created.id}/start`, { key: ann.key });

    const annStream = await openStream(`/games/${created.id}/events`, ann.key);
    const benStream = await openStream(`/games/${created.id}/events`, ben.key);
    assert.equal((await annStream.next()).data.you, 'p1');
    assert.equal((await benStream.next()).data.you, 'p2');

    await moveNow(created.id, ann.key, { pick: 8 });
    const annView = (await annStream.next()).data;
    const benView = (await benStream.next()).data;
    assert.equal(annView.status, 'active');
    assert.equal(benView.status, 'active');
    assert.deepEqual((annView.state as SecretPickState).pending, { p1: 8 });
    assert.deepEqual((benView.state as SecretPickState).pending, { p1: null });
    annStream.close();
    benStream.close();
  });

  it('401s for a bad key, before opening the stream', async () => {
    const { id } = await newCounterGame();
    const res = await fetch(`${base}/games/${id}/events`, { headers: { authorization: 'Bearer nope' } });
    assert.equal(res.status, 401);
    await res.body?.cancel();
  });

  it('never reveals pending simultaneous picks', async () => {
    const created = (await call('POST', '/games', { body: { type: 'secret-pick', config: { rounds: 1 } } })).body;
    const ann = (await call('POST', `/games/${created.id}/players`, { body: { name: 'Ann' } })).body;
    const ben = (await call('POST', `/games/${created.id}/players`, { body: { name: 'Ben' } })).body;
    await call('POST', `/games/${created.id}/start`, { key: ann.key });

    const stream = await openStream(`/games/${created.id}/events`);
    await stream.next(); // current state
    await moveNow(created.id, ann.key, { pick: 8 });
    const pending = await stream.next();
    assert.equal(pending.data.status, 'active');
    assert.deepEqual((pending.data.state as SecretPickState).pending, { p1: null });
    assert.ok(!JSON.stringify(pending.data.state).includes('8'), 'pick leaked over SSE');

    await moveNow(created.id, ben.key, { pick: 3 });
    const resolved = await stream.next();
    assert.equal(resolved.data.status, 'finished');
    assert.deepEqual((resolved.data.state as SecretPickState).history, [{ p1: 8, p2: 3 }]);
    stream.close();
  });
});

describe('SSE when something goes wrong', () => {
  /** Reads wait for `delay` and fail while `broken`, as with a database. */
  class SlowStore extends MemoryStore {
    delay = 0;
    broken = false;
    override async get(id: string) {
      if (this.delay) await sleep(this.delay);
      if (this.broken) throw new Error('database down');
      return super.get(id);
    }
  }

  async function setup(t: TestContext) {
    const store = new SlowStore();
    const { logger, entries } = captureLogger();
    const registry = new GameRegistry().register(counterGame);
    const { server, manager } = createGameServer({ registry, store, logger });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const { id } = await manager.create('counter');
    const { port } = server.address() as AddressInfo;
    const count = (msg: string) => entries.filter((e) => e.msg === msg).length;
    const until = async (condition: () => boolean) => {
      for (let i = 0; i < 200 && !condition(); i++) await sleep(10);
      assert.ok(condition(), 'timed out');
    };
    return { store, manager, id, port, count, until };
  }

  it('closes a stream whose client left before it opened', async (t) => {
    const { store, id, port, count, until } = await setup(t);
    store.delay = 100;
    const socket = connect(port, 'localhost');
    await once(socket, 'connect');
    socket.write(`GET /games/${id}/events HTTP/1.1\r\nHost: localhost\r\n\r\n`);
    await sleep(30); // the server is now reading the game
    socket.destroy();
    await until(() => count('stream opened') === 1);
    await until(() => count('stream closed') === 1);
  });

  it('ends the stream when a push fails, so that the client reconnects and catches up', async (t) => {
    const { store, manager, id, port, count, until } = await setup(t);
    const events = `http://localhost:${port}/games/${id}/events`;
    const reader = (await fetch(events)).body!.getReader();
    await reader.read(); // the current state

    store.broken = true;
    await manager.join(id, 'Ann');
    const { done } = await reader.read();
    assert.equal(done, true);
    await until(() => count('stream closed') === 1);
    assert.equal(count('stream push failed'), 1);

    store.broken = false;
    const again = await fetch(events, { headers: { 'last-event-id': '0' } });
    const next = again.body!.getReader();
    assert.match(new TextDecoder().decode((await next.read()).value), /"Ann"/);
    await next.cancel();
  });
});

describe('logging', () => {
  it('logs each request with its route pattern, game, status and error code, but never keys or bodies', async () => {
    const { id, ann, ben } = await newCounterGame();
    const { phase } = (await call('POST', `/games/${id}/start`, { key: ann.key })).body;
    entries.length = 0;

    const ok = await fetch(`${base}/games/${id}/moves`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ann.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ move: { add: 3, note: 'not part of the move' }, expectedPhase: phase }),
    });
    const { phase: next } = (await ok.json()) as { phase: number };
    const outOfTurn = { move: { add: 1 }, expectedPhase: next };
    await call('POST', `/games/${id}/moves`, { body: outOfTurn, key: ann.key }); // Ben's turn: 403

    const requests = entries.filter((e) => e.msg === 'request' || e.msg === 'request rejected');
    assert.deepEqual(
      requests.map((e) => [e.level, e.method, e.route, e.gameId, e.status, e.code]),
      [
        [LEVEL.debug, 'POST', '/games/:id/moves', id, 200, undefined],
        [LEVEL.info, 'POST', '/games/:id/moves', id, 403, 'NOT_YOUR_TURN'],
      ],
    );
    assert.equal(requests[0]!.requestId, ok.headers.get('x-request-id'));
    // The move is logged at debug as the game parsed it: the extra field in the body is dropped.
    const moves = entries.filter((e) => e.msg === 'move');
    assert.deepEqual(
      moves.map((e) => [e.level, e.gameId, e.player, e.move]),
      [[LEVEL.debug, id, 'p1', { add: 3 }]],
    );

    const text = JSON.stringify(entries);
    for (const secret of [ann.key, ben.key, 'not part of the move'])
      assert.ok(!text.includes(secret), `logged ${secret}`);
    assert.ok(!JSON.stringify(requests).includes('"add"'), 'logged a request body');
    assert.ok(!entries.some((e) => e.msg === 'request body'), 'logged a body below trace');
  });

  it('logs request bodies at trace (verbose mode): cut short, control characters escaped, never a key', async () => {
    const verbose = captureLogger('trace');
    const { server: traced } = createGameServer({
      registry: new GameRegistry().register(counterGame),
      logger: verbose.logger,
    });
    await new Promise<void>((resolve) => traced.listen(0, resolve));
    const url = `http://localhost:${(traced.address() as AddressInfo).port}`;
    const post = (path: string, body: string) =>
      fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((r) =>
        r.json(),
      );
    try {
      const game = (await post('/games', '{"type":"counter"}')) as { id: string };
      const joined = (await post(`/games/${game.id}/players`, '{"name":"ann"}')) as { key: string };
      await post(`/games/${game.id}/players`, '{"name":\u001b[31m'); // invalid JSON with an escape code: 400
      await post(`/games/${game.id}/players`, JSON.stringify({ name: 'x'.repeat(2000) })); // too long: 400
      await post(`/games/${game.id}/players`, 'y'.repeat(70 * 1024)); // over the size limit: never read
      await fetch(`${url}/games/${game.id}`); // a GET has no body

      const bodies = verbose.entries.filter((e) => e.msg === 'request body');
      assert.deepEqual(
        bodies.map((e) => [e.level, e.body]),
        [
          [LEVEL.trace, '{"type":"counter"}'],
          [LEVEL.trace, '{"name":"ann"}'],
          [LEVEL.trace, '{"name":\\u001b[31m'],
          [LEVEL.trace, `{"name":"${'x'.repeat(1024 - 9)}… (2011 chars)`],
        ],
      );
      const requests = verbose.entries.filter((e) => e.msg === 'request' || e.msg === 'request rejected');
      assert.deepEqual(
        bodies.map((e) => e.requestId),
        requests
          .filter((e) => e.method === 'POST')
          .slice(0, 4) // the fifth POST was over the size limit, so its body was never read
          .map((e) => e.requestId),
      );
      assert.ok(!JSON.stringify(verbose.entries).includes(joined.key), 'logged a key');
    } finally {
      traced.closeAllConnections();
      traced.close();
    }
  });

  it('logs games starting and finishing at info', async () => {
    const { id, ann, ben } = await newCounterGame();
    entries.length = 0;
    await call('POST', `/games/${id}/start`, { key: ann.key });
    for (let i = 0; i < 20; i++) {
      const { body } = await moveNow(id, i % 2 ? ben.key : ann.key, { add: 3 });
      if (body.status === 'finished') break;
    }
    const lifecycle = entries.filter((e) => e.level === LEVEL.info && e.gameId === id).map((e) => e.msg);
    assert.deepEqual(lifecycle, ['game started', 'game finished']);
    const finished = entries.find((e) => e.msg === 'game finished')!;
    assert.equal(finished.type, 'counter');
    assert.ok('outcome' in finished && 'moves' in finished && 'durationMs' in finished);
  });

  it('logs streams opening and closing, with who is watching', async () => {
    const { id, ann } = await newCounterGame();
    entries.length = 0;
    const stream = await openStream(`/games/${id}/events`, ann.key);
    await stream.next();
    stream.close();
    for (let i = 0; i < 50 && !entries.some((e) => e.msg === 'stream closed'); i++)
      await new Promise((r) => setTimeout(r, 10));
    const streamLogs = entries.filter((e) => e.msg.startsWith('stream'));
    assert.deepEqual(
      streamLogs.map((e) => [e.msg, e.gameId, e.viewer]),
      [
        ['stream opened', id, 'p1'],
        ['stream closed', id, 'p1'],
      ],
    );
    assert.equal(streamLogs[1]!.sent, 1);
  });
});

describe('webRoot', () => {
  it('serves files at the paths that the API does not use', async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'gs-web-'));
    t.after(() => rm(folder, { recursive: true }));
    const webRoot = join(folder, 'web');
    await mkdir(webRoot);
    await writeFile(join(folder, 'private.txt'), 'private');
    await writeFile(join(webRoot, 'index.html'), '<p>The app</p>');
    await writeFile(join(webRoot, 'app.js'), 'run()');
    await writeFile(join(webRoot, 'game-types'), 'not the API');

    const registry = new GameRegistry().register(counterGame);
    const app = createGameApp(new GameManager({ registry }), { logger, webRoot });
    const get = (path: string) => app.request(path);

    const page = await get('/?game=some-id');
    assert.equal(await page.text(), '<p>The app</p>');
    assert.match(page.headers.get('content-type')!, /^text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const script = await get('/app.js');
    assert.equal(await script.text(), 'run()');
    assert.match(script.headers.get('content-type')!, /javascript/);

    assert.deepEqual(Object.keys((await (await get('/game-types')).json()) as object), ['gameTypes']);
    for (const path of ['/missing', '/games/missing', '/..%2fprivate.txt', '/%2e%2e/private.txt']) {
      const response = await get(path);
      assert.equal(response.status, 404, path);
      assert.equal(((await response.json()) as ErrorResponse).error.code, ErrorCode.NOT_FOUND, path);
    }
  });
});

describe('the stats line', () => {
  it('counts what this process did, even for a game that started on another server', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const registry = new GameRegistry().register(counterGame);
    const store = new MemoryStore();
    const other = new GameManager({ registry, store });
    const { id } = await other.create('counter', { target: 1 });
    const ann = await other.join(id, 'Ann');
    await other.join(id, 'Ben');
    const started = await other.start(id, ann.key);
    assert.ok(started.status === 'active');

    const { logger, entries } = captureLogger();
    const { server, manager } = createGameServer({ registry, store, logger, statsIntervalMs: 1000 });
    t.after(() => server.close());
    const end = await manager.move(id, ann.key, { add: 1 }, started.phase);
    assert.equal(end.status, 'finished');
    t.mock.timers.tick(1000);

    const stats = entries.find((entry) => entry.msg === 'stats')!;
    assert.deepEqual(stats.games, { started: 0, finished: 1, moves: 1, deadlines: 0 });
  });
});
