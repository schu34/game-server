import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { GameClientError, PlayerSession, type SubscribeOptions } from '@gs/client';
import type { GameView, StartedGameView } from '@gs/sdk';
import { useGame, usePhaseState, useSecondsLeft } from '#src/index.ts';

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
function fakeSession() {
  const session = new PlayerSession('http://server', 'g', { playerId: 'p', key: 'k' });
  let onState!: (game: GameView) => void;
  let options!: SubscribeOptions;
  const close = vi.fn();
  const subscribe = vi.spyOn(session, 'subscribe').mockImplementation(async (listener, given = {}) => {
    onState = listener;
    options = given;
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

afterEach(() => void vi.useRealTimers());

describe('useGame', () => {
  it('shows the newest view, and stops listening when it unmounts', async () => {
    const { session, push, close } = fakeSession();
    const { result, unmount } = await openGame(session);
    push(view(2));
    push(view(1));
    expect(result.current.view?.version).toBe(2);
    unmount();
    expect(close).toHaveBeenCalledOnce();
  });

  it('sends a move with the phase of the view it was chosen from', async () => {
    const { session, push } = fakeSession();
    const move = vi.spyOn(session, 'move').mockResolvedValue(view(3));
    const { result } = await openGame(session);
    push(view(1, { phase: 7 }));
    const chosenFrom = result.current;
    push(view(2, { phase: 8 }));
    await act(() => chosenFrom.move('m'));
    expect(move).toHaveBeenCalledExactlyOnceWith('m', 7);
    expect(result.current.view?.version, 'the response has the next view').toBe(3);
  });

  it('says why a move was refused, until the game moves on', async () => {
    const { session, push } = fakeSession();
    vi.spyOn(session, 'move').mockRejectedValue(new GameClientError(400, 'INVALID_MOVE', 'No'));
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(() => result.current.move('m'));
    expect(result.current.actionError?.message).toBe('No');
    expect(result.current.pending).toBe(false);
    push(view(2, { phase: 1 })); // another player decided
    expect(result.current.actionError?.message).toBe('No');
    push(view(3, { phase: 2 }));
    expect(result.current.actionError).toBe(null);
  });

  it('sends one move at a time', async () => {
    const { session, push } = fakeSession();
    let answer!: (game: GameView) => void;
    const move = vi.spyOn(session, 'move').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(async () => {
      void result.current.move('m'); // a double-click, before the page is drawn again
      void result.current.move('m');
    });
    expect(result.current.pending).toBe(true);
    await act(async () => answer(view(2, { phase: 1 })));
    expect(result.current.pending).toBe(false);
    expect(move).toHaveBeenCalledOnce();
  });

  it("doesn't wait for an answer once the game has moved on", async () => {
    const { session, push } = fakeSession();
    let fail!: (error: Error) => void;
    vi.spyOn(session, 'move').mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(async () => void result.current.move('first'));
    push(view(2, { phase: 1 })); // another player decided
    expect(result.current.pending).toBe(true);
    push(view(3, { phase: 2 }));
    expect(result.current.pending).toBe(false);

    vi.mocked(session.move).mockReturnValueOnce(new Promise(() => {}));
    await act(async () => void result.current.move('second'));
    await act(async () => fail(new GameClientError(409, 'CONFLICT', 'Too late')));
    expect(result.current.pending, 'the second move still is').toBe(true);
    expect(result.current.actionError, 'the error was for the first move').toBe(null);
  });

  it('has moved on when the game ends, even if the phase is the same', async () => {
    const { session, push } = fakeSession();
    vi.spyOn(session, 'move').mockRejectedValueOnce(new GameClientError(400, 'INVALID_MOVE', 'No'));
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(() => result.current.move('m'));
    expect(result.current.actionError?.message).toBe('No');
    vi.mocked(session.move).mockReturnValueOnce(new Promise(() => {}));
    await act(async () => void result.current.move('resign'));
    expect(result.current.pending).toBe(true);
    push(view(2, { phase: 1, status: 'finished' }));
    expect(result.current.pending).toBe(false);
    expect(result.current.actionError).toBe(null);
  });

  it('reports a late refusal, but not a lost connection, after the game has moved on', async () => {
    const { session, push } = fakeSession();
    const { result } = await openGame(session);
    for (const [phase, error, shown] of [
      [1, new TypeError('Failed to fetch'), undefined],
      [2, new GameClientError(409, 'CONFLICT', 'Too late'), 'Too late'],
    ] as const) {
      let fail!: (error: Error) => void;
      vi.spyOn(session, 'move').mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
      push(view(phase));
      await act(async () => void result.current.move('m'));
      push(view(phase + 1));
      await act(async () => fail(error));
      expect(result.current.actionError?.message).toBe(shown);
    }
  });

  it('lets the player try again if the server never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { session, push } = fakeSession();
    let answer!: (game: GameView) => void;
    vi.spyOn(session, 'move').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = await openGame(session);
    push(view(1, { phase: 1 }));
    await act(async () => void result.current.move('m'));
    await act(async () => vi.advanceTimersByTime(9_999));
    expect(result.current.pending).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(result.current.pending).toBe(false);
    expect(result.current.actionError?.message).toMatch(/didn’t answer/);
    await act(async () => answer(view(2, { phase: 1 })));
    expect(result.current.actionError, 'it did after all').toBe(null);
  });

  it('says when the connection is lost and back', async () => {
    const { session, drop, reconnect } = fakeSession();
    const { result } = await openGame(session);
    expect(result.current.connection).toBe('live');
    drop(new Error('gone'));
    expect(result.current.connection).toBe('lost');
    expect(result.current.connectionError?.message).toBe('gone');
    reconnect();
    expect(result.current.connection).toBe('live');
    expect(result.current.connectionError).toBe(null);
    drop(new GameClientError(404, 'NOT_FOUND', 'No such game'));
    expect(result.current.connection).toBe('failed');
  });

  it('keeps trying if it cannot connect at first, unless that cannot help', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { session, subscribe } = fakeSession();
    subscribe
      .mockRejectedValueOnce(new Error('server is down'))
      .mockRejectedValueOnce(new GameClientError(404, 'NOT_FOUND', 'No such game'));
    const { result } = await openGame(session);
    expect(result.current.connection).toBe('lost');
    await act(async () => vi.advanceTimersByTime(1000));
    expect(result.current.connection).toBe('failed');
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(subscribe).toHaveBeenCalledTimes(2);
  });

  it("takes a new player's own view, though they have already seen that version", async () => {
    const watching = fakeSession();
    const playing = fakeSession();
    const { result, rerender } = renderHook(({ viewer }) => useGame(viewer, null), {
      initialProps: { viewer: watching.session },
    });
    await act(async () => {});
    watching.push(view(1));
    rerender({ viewer: playing.session });
    await act(async () => {});
    expect(result.current.view?.you, 'keeps the old view until the new one arrives').toBe(null);
    playing.push(view(1, { you: 'p' }));
    expect(result.current.view?.you).toBe('p');
  });

  it("counts down by the server's clock", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: 1_000_000 });
    const { session, push } = fakeSession();
    const { result } = renderHook(() => useSecondsLeft(useGame(session, session).deadline));
    await act(async () => {});
    expect(result.current).toBe(null);
    push(view(1, { now: 5000, deadline: 7500 })); // this device's clock is far ahead
    expect(result.current).toBe(3);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(2);
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).toBe(0);
  });
});

describe('usePhaseState', () => {
  it('forgets the choice when the phase changes', () => {
    const { result, rerender } = renderHook(({ phase }) => usePhaseState<string | null>(phase, null), {
      initialProps: { phase: 1 },
    });
    act(() => result.current[1]('piece'));
    rerender({ phase: 1 });
    expect(result.current[0]).toBe('piece');
    rerender({ phase: 2 });
    expect(result.current[0]).toBe(null);
  });
});
