import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { GameServer } from '@gs/client';
import { createAndJoin, useSeat } from '../src/index.ts';

/** A server where the nth player to join gets the id `pn` and the key `kn`. */
function fakeServer(): GameServer {
  let joined = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (!String(url).endsWith('/players')) return Response.json({ id: 'g' });
    joined += 1;
    return Response.json({ playerId: `p${joined}`, key: `k${joined}` });
  });
  return new GameServer('http://server');
}

describe('seats', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  /** What a new tab starts with: the same `localStorage`, but its own `sessionStorage`. */
  const openNewTab = () => sessionStorage.clear();
  /** Load the page in the current tab. */
  const openGame = (server: GameServer, gameId = 'g') => renderHook(() => useSeat(server, gameId)).result;
  const playerIn = (tab: ReturnType<typeof openGame>) => tab.current.session?.playerId ?? null;

  it('watches until it joins, then keeps the seat after a reload', async () => {
    const server = fakeServer();
    const tab = openGame(server);
    expect(playerIn(tab)).toBe(null);
    await act(() => tab.current.join('Ada'));
    expect(tab.current.session?.seat).toEqual({ playerId: 'p1', key: 'k1' });
    expect(tab.current.viewer).toBe(tab.current.session);

    const reloaded = openGame(server);
    expect(reloaded.current.session?.seat).toEqual({ playerId: 'p1', key: 'k1' });
  });

  it('gives the seat to whoever creates a game', async () => {
    const server = fakeServer();
    expect(await createAndJoin(server, 'some-game', 'Ada')).toBe('g');
    expect(playerIn(openGame(server))).toBe('p1');
  });

  it('lets two tabs of a browser have different seats', async () => {
    const server = fakeServer();
    const first = openGame(server);
    await act(() => first.current.join('Ada'));

    openNewTab();
    const second = openGame(server);
    expect(playerIn(second), 'a new tab only watches').toBe(null);
    await act(() => second.current.join('Bob'));
    expect(playerIn(openGame(server))).toBe('p2');

    openNewTab();
    const third = openGame(server);
    expect(third.current.saved.map((seat) => seat.name)).toEqual(['Ada', 'Bob']);
    act(() => third.current.resume(third.current.saved[0]!));
    expect(third.current.session?.seat).toEqual({ playerId: 'p1', key: 'k1' });
    expect(playerIn(openGame(server)), 'and keeps it after a reload').toBe('p1');
  });

  it('keeps the seats of different games apart', async () => {
    const server = fakeServer();
    const first = openGame(server);
    await act(() => first.current.join('Ada'));
    const other = openGame(server, 'other');
    expect(playerIn(other)).toBe(null);
    expect(other.current.saved).toEqual([]);
  });

  it('still works for this page if storage is blocked', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(blocked);
    const tab = openGame(fakeServer());
    await act(() => tab.current.join('Ada'));
    expect(playerIn(tab)).toBe('p1');
  });
});
