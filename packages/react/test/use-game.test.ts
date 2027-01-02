import './dom.ts';
import assert from 'node:assert/strict';
import { afterEach, describe, it, type TestContext } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { GameClientError, PlayerSession, type SubscribeOptions } from '@gs/client';
import type { GameView, StartedGameView } from '@gs/sdk';
import { useGame, usePhaseState, useSecondsLeft } from '../src/index.ts';

const view = (version: number, fields: Partial<StartedGameView> = {}): GameView => ({
  id: 'g',
  type: 'some-game',
  config: null,
  version,
  players: [],
  activePlayers: [],
  deadline: null,
  outcome: null,
  you: null,
  status: 'active',
  now: 0,
  phase: version,
  state: null,
  ...fields,
});

/** A session whose stream and responses the test controls. */
function fakeSession(t: TestContext) {
  const session = new PlayerSession('http://server', 'g', { playerId: 'p', key: 'k' });
  let onState!: (game: GameView) => void;
  let options!: SubscribeOptions;
  const close = t.mock.fn();
  const subscribe = t.mock.method(session, 'subscribe', async (...args: Parameters<typeof session.subscribe>) => {
    onState = args[0];
    options = args[1] ?? {};
    return { close, done: Promise.resolve() };
  });
  return {
    session,
    subscribe,
    close,
    push: (game: GameView) => act(() => onState(game)),
    drop: (error: Error) => act(() => options.onError?.(error)),
    reconnect: () => act(() => options.onReconnect?.()),
  };
}

/** Renders the hook, and waits for it to connect. */
async function openGame(session: PlayerSession) {
  const { result, unmount } = renderHook(() => useGame(session, session));
  await act(async () => {});
  return { result, unmount };
}

afterEach(cleanup);

describe('useGame', () => {
  it('shows the newest view, and stops listening when it unmounts', async (t) => {
    const { session, push, close } = fakeSession(t);
    const { result, unmount } = await openGame(session);
    push(view(2));
    push(view(1));
    assert.equal(result.current.view?.version, 2);
    unmount();
    assert.equal(close.mock.callCount(), 1);
  });

  it('sends a move with the phase of the view it was chosen from', async (t) => {
    const { session, push } = fakeSession(t);
    const move = t.mock.method(session, 'move', async () => view(3));
    const { result } = await openGame(session);
    push(view(1, { phase: 7 }));
    const chosenFrom = result.current;
    push(view(2, { phase: 8 }));
    await act(() => chosenFrom.move('m'));
    assert.deepEqual(move.mock.calls[0]!.arguments, ['m', 7]);
    assert.equal(result.current.view?.version, 3, 'the response has the next view');
  });

  it('says why a move was refused, until the game moves on', async (t) => {
    const { session, push } = fakeSession(t);
    t.mock.method(session, 'move', async () => {
      throw new GameClientError(400, 'INVALID_MOVE', 'No');
    });
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(() => result.current.move('m'));
    assert.equal(result.current.actionError?.message, 'No');
    assert.equal(result.current.pending, false);
    push(view(2, { phase: 1 })); // another player decided
    assert.equal(result.current.actionError?.message, 'No');
    push(view(3, { phase: 2 }));
    assert.equal(result.current.actionError, null);
  });

  it('says when the connection is lost and back', async (t) => {
    const { session, drop, reconnect } = fakeSession(t);
    const { result } = await openGame(session);
    assert.equal(result.current.connection, 'live');
    drop(new Error('gone'));
    assert.equal(result.current.connection, 'lost');
    assert.equal(result.current.connectionError?.message, 'gone');
    reconnect();
    assert.equal(result.current.connection, 'live');
    assert.equal(result.current.connectionError, null);
    drop(new GameClientError(404, 'NOT_FOUND', 'No such game'));
    assert.equal(result.current.connection, 'failed');
  });

  it('keeps trying if it cannot connect at first, unless that cannot help', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { session, subscribe } = fakeSession(t);
    const errors = [new Error('server is down'), new GameClientError(404, 'NOT_FOUND', 'No such game')];
    const fail = async () => {
      throw errors.shift();
    };
    subscribe.mock.mockImplementation(fail);
    const { result } = await openGame(session);
    assert.equal(result.current.connection, 'lost');
    await act(async () => t.mock.timers.tick(1000));
    assert.equal(result.current.connection, 'failed');
    await act(async () => t.mock.timers.tick(10_000));
    assert.equal(subscribe.mock.callCount(), 2);
  });

  it("takes a new player's own view, though they have already seen that version", async (t) => {
    const watching = fakeSession(t);
    const playing = fakeSession(t);
    const { result, rerender } = renderHook(({ viewer }) => useGame(viewer, null), {
      initialProps: { viewer: watching.session },
    });
    await act(async () => {});
    watching.push(view(1));
    rerender({ viewer: playing.session });
    await act(async () => {});
    assert.equal(result.current.view?.you, null, 'keeps the old view until the new one arrives');
    playing.push(view(1, { you: 'p' }));
    assert.equal(result.current.view?.you, 'p');
  });

  it("counts down by the server's clock", async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 });
    const { session, push } = fakeSession(t);
    const { result } = renderHook(() => useSecondsLeft(useGame(session, session).deadline));
    await act(async () => {});
    assert.equal(result.current, null);
    push(view(1, { now: 5000, deadline: 7500 })); // this device's clock is far ahead
    assert.equal(result.current, 3);
    act(() => t.mock.timers.tick(1000));
    assert.equal(result.current, 2);
    act(() => t.mock.timers.tick(60_000));
    assert.equal(result.current, 0);
  });
});

describe('usePhaseState', () => {
  it('forgets the choice when the phase changes', () => {
    const { result, rerender } = renderHook(({ phase }) => usePhaseState<string | null>(phase, null), {
      initialProps: { phase: 1 },
    });
    act(() => result.current[1]('piece'));
    rerender({ phase: 1 });
    assert.equal(result.current[0], 'piece');
    rerender({ phase: 2 });
    assert.equal(result.current[0], null);
  });
});
