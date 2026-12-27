import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import type { GameView } from '@gs/sdk';
import { GameServer } from '../src/index.ts';

/** A server that answers the nth connection (from 1) with `handle`. */
async function serve(t: TestContext, handle: (n: number, res: ServerResponse, req: IncomingMessage) => void) {
  const responses: ServerResponse[] = [];
  const server = createServer((req, res) => {
    responses.push(res);
    handle(responses.length, res, req);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const games = new GameServer(`http://localhost:${(server.address() as AddressInfo).port}`);
  return { spectator: games.spectate('g'), responses };
}

function sendState(res: ServerResponse, version: number): void {
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`id: ${version}\nevent: state\ndata: ${JSON.stringify({ version })}\n\n`);
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await sleep(10);
  assert.ok(condition(), 'timed out');
}

/** Like `until`, for tests that mock `setTimeout`. The test's own timeout is the limit. */
async function untilMocked(t: TestContext, condition: () => boolean): Promise<void> {
  while (!condition()) {
    t.signal.throwIfAborted();
    await nextTurn();
  }
}

describe('subscribe', { timeout: 10_000 }, () => {
  it('reconnects from the last version when the connection goes silent', { timeout: 10_000 }, async (t) => {
    // The client's timers only run when told to, so a slow machine can't make a healthy connection look silent.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { spectator, responses } = await serve(t, (n, res, req) => {
      if (n === 2) assert.equal(req.headers['last-event-id'], '1');
      sendState(res, n);
    });
    const seen: number[] = [];
    const errors: string[] = [];
    const subscription = await spectator.subscribe((game: GameView) => seen.push(game.version), {
      idleTimeoutMs: 100,
      retryMs: 1,
      onError: (error) => errors.push(error.message),
    });
    t.after(() => subscription.close()); // also if the test fails, so that the run can end
    await untilMocked(t, () => seen.length === 1);
    t.mock.timers.tick(99);
    await nextTurn();
    assert.deepEqual(errors, []); // not silent for long enough yet
    t.mock.timers.tick(1);
    await untilMocked(t, () => errors.length === 1);
    t.mock.timers.tick(1); // the wait before reconnecting
    await untilMocked(t, () => seen.length === 2);
    subscription.close();
    await subscription.done;
    assert.deepEqual(seen, [1, 2]);
    assert.deepEqual(errors, ['Nothing received for 100 ms']);
    await untilMocked(t, () => responses[0]!.destroyed); // the dead connection was given up
  });

  it('says when the stream is back, even if nothing changed meanwhile', async (t) => {
    const { spectator, responses } = await serve(t, (n, res) => {
      if (n === 1) sendState(res, 1);
      else res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders(); // nothing new to send
    });
    const events: string[] = [];
    const subscription = await spectator.subscribe(() => events.push('state'), {
      retryMs: 1,
      onError: () => events.push('error'),
      onReconnect: () => events.push('reconnected'),
    });
    t.after(() => subscription.close()); // also if the test fails, so that the run can end
    await until(() => events.length === 1);
    responses[0]!.destroy();
    await until(() => events.length === 3);
    subscription.close();
    await subscription.done;
    assert.deepEqual(events, ['state', 'error', 'reconnected']);
  });

  it('keeps the stream open when `onReconnect` throws', async (t) => {
    const { spectator, responses } = await serve(t, (n, res) => {
      if (n === 1) sendState(res, 1);
      else res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
    });
    const seen: number[] = [];
    const errors: string[] = [];
    const subscription = await spectator.subscribe((game: GameView) => seen.push(game.version), {
      retryMs: 1,
      onError: (error) => errors.push(error.message),
      onReconnect: () => {
        throw new Error('a bug in the UI');
      },
    });
    t.after(() => subscription.close()); // also if the test fails, so that the run can end
    await until(() => seen.length === 1);
    responses[0]!.destroy();
    await until(() => errors.includes('a bug in the UI'));
    sendState(responses[1]!, 2); // still being read
    await until(() => seen.length === 2);
    subscription.close();
    await subscription.done;
    assert.equal(responses.length, 2);
  });

  it('stays connected while heartbeats arrive', { timeout: 10_000 }, async (t) => {
    // The client's and the server's timers only run when told to, so a slow machine can't delay a heartbeat.
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let received = 0; // chunks that reached the client: it doesn't report heartbeats itself
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
      const response = await realFetch(...args);
      const count = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += 1;
          controller.enqueue(chunk);
        },
      });
      return new Response(response.body!.pipeThrough(count), response);
    });
    const { spectator, responses } = await serve(t, (_, res) => {
      sendState(res, 1);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 50);
      res.on('close', () => clearInterval(heartbeat));
    });
    const errors: Error[] = [];
    const subscription = await spectator.subscribe(() => {}, {
      idleTimeoutMs: 400,
      retryMs: 1,
      onError: (error) => errors.push(error),
    });
    t.after(() => subscription.close()); // also if the test fails, so that the run can end
    await untilMocked(t, () => received === 1); // the state
    for (let beat = 1; beat <= 20; beat++) {
      t.mock.timers.tick(50); // 1000 ms in all, well past the idle timeout
      await untilMocked(t, () => received === 1 + beat);
      await nextTurn(); // let the client read it
    }
    subscription.close();
    await subscription.done;
    assert.deepEqual(errors, []);
    assert.equal(responses.length, 1);
  });

  it('gives up on a connection that is never answered', async (t) => {
    const { spectator } = await serve(t, () => {});
    await assert.rejects(
      spectator.subscribe(() => {}, { idleTimeoutMs: 50 }),
      /Nothing received for 50 ms/,
    );
  });

  it('closes the connection when `onState` throws, before opening another', async (t) => {
    const { spectator, responses } = await serve(t, (n, res) => sendState(res, n));
    let calls = 0;
    const subscription = await spectator.subscribe(
      () => {
        calls += 1;
        if (calls === 1) throw new Error('a bug in the UI');
      },
      { retryMs: 1 },
    );
    t.after(() => subscription.close()); // also if the test fails, so that the run can end
    await until(() => calls === 2 && responses[0]!.destroyed);
    subscription.close();
    await subscription.done;
    await until(() => responses[1]!.destroyed);
  });
});
