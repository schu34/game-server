import './dom.ts';
import assert from 'node:assert/strict';
import { beforeEach, describe, it, type TestContext } from 'node:test';
import { act, cleanup, renderHook } from '@testing-library/react';
import { GameServer } from '@gs/client';
import { createAndJoin, useSeat } from '../src/index.ts';
import { openNewTab } from './dom.ts';

/** A server where the nth player to join gets the id `pn` and the key `kn`. */
function fakeServer(t: TestContext): GameServer {
  let joined = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!url.endsWith('/players')) return Response.json({ id: 'g' });
    joined += 1;
    return Response.json({ playerId: `p${joined}`, key: `k${joined}` });
  });
  return new GameServer('http://server');
}

describe('seats', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
  });

  /** Load the page in the current tab. */
  const openGame = (server: GameServer, gameId = 'g') => renderHook(() => useSeat(server, gameId)).result;
  const playerIn = (tab: ReturnType<typeof openGame>) => tab.current.session?.playerId ?? null;

  it('watches until it joins, then keeps the seat after a reload', async (t) => {
    const server = fakeServer(t);
    const tab = openGame(server);
    assert.equal(playerIn(tab), null);
    await act(() => tab.current.join('Ada'));
    assert.deepEqual(tab.current.session?.seat, { playerId: 'p1', key: 'k1' });
    assert.equal(tab.current.viewer, tab.current.session);

    const reloaded = openGame(server);
    assert.deepEqual(reloaded.current.session?.seat, { playerId: 'p1', key: 'k1' });
  });

  it('gives the seat to whoever creates a game', async (t) => {
    const server = fakeServer(t);
    assert.equal(await createAndJoin(server, 'some-game', 'Ada'), 'g');
    assert.equal(playerIn(openGame(server)), 'p1');
  });

  it('lets two tabs of a browser have different seats', async (t) => {
    const server = fakeServer(t);
    const first = openGame(server);
    await act(() => first.current.join('Ada'));

    openNewTab();
    const second = openGame(server);
    assert.equal(playerIn(second), null, 'a new tab only watches');
    await act(() => second.current.join('Bob'));
    assert.equal(playerIn(openGame(server)), 'p2');

    openNewTab();
    const third = openGame(server);
    assert.deepEqual(
      third.current.saved.map((seat) => seat.name),
      ['Ada', 'Bob'],
    );
    act(() => third.current.resume(third.current.saved[0]!));
    assert.deepEqual(third.current.session?.seat, { playerId: 'p1', key: 'k1' });
    assert.equal(playerIn(openGame(server)), 'p1', 'and keeps it after a reload');
  });

  it('keeps the seats of different games apart', async (t) => {
    const server = fakeServer(t);
    const first = openGame(server);
    await act(() => first.current.join('Ada'));
    const other = openGame(server, 'other');
    assert.equal(playerIn(other), null);
    assert.deepEqual(other.current.saved, []);
  });

  it('still works for this page if storage is blocked', async (t) => {
    const blocked = () => {
      throw new Error('blocked');
    };
    const real = { localStorage, sessionStorage };
    t.after(() => {
      for (const [name, value] of Object.entries(real)) {
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
      }
    });
    for (const name of Object.keys(real)) Object.defineProperty(globalThis, name, { get: blocked, configurable: true });
    const tab = openGame(fakeServer(t));
    await act(() => tab.current.join('Ada'));
    assert.equal(playerIn(tab), 'p1');
  });
});
