import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameClientError, PlayerSession } from '@gs/client';
import type { GameView, LobbyGameView, StartedGameView } from '@gs/sdk';
import { defineGameUi } from '../src/game-ui.ts';
import { GameScreen } from '../src/GameScreen.tsx';
import { games } from '../src/games.ts';
import { server } from '../src/server.ts';

games['some-game'] = defineGameUi({
  title: 'Some game',
  summary: '',
  Board: ({ canMove, move }) => (
    <button disabled={!canMove} onClick={() => move('m')}>
      Move
    </button>
  ),
});

const base = {
  id: 'g',
  type: 'some-game',
  config: null,
  version: 1,
  players: [
    { id: 'ada', name: 'Ada' },
    { id: 'bob', name: 'Bob' },
  ],
  activePlayers: [],
  deadline: null,
  outcome: null,
};
const lobby: LobbyGameView = { ...base, status: 'lobby', players: [], you: null };
const started = (fields: Partial<StartedGameView>): StartedGameView => ({
  ...base,
  status: 'active',
  now: 0,
  phase: 1,
  state: null,
  you: 'ada',
  ...fields,
});

/** A connection to the game where the test decides what the server sends. */
function fakeSession() {
  const session = new PlayerSession('http://server', 'g', { playerId: 'ada', key: 'k' });
  let onState!: (view: GameView) => void;
  vi.spyOn(session, 'subscribe').mockImplementation(async (listener) => {
    onState = listener;
    return { close() {}, done: Promise.resolve() };
  });
  return { session, show: (view: GameView) => act(() => onState(view)) };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string) => act(async () => void fireEvent.click(button(name)));

/** Open the game's page as someone watching it. */
async function open() {
  const spectator = fakeSession();
  vi.spyOn(server, 'spectate').mockReturnValue(spectator.session);
  render(<GameScreen gameId="g" />);
  await act(async () => {});
  return spectator;
}

/** Open the game's page, and join as Ada. */
async function openAndJoin() {
  const player = fakeSession();
  const join = vi.spyOn(server, 'join').mockResolvedValue(player.session);
  vi.spyOn(server, 'session').mockReturnValue(player.session);
  const spectator = await open();
  spectator.show(lobby);
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: ' Ada ' } });
  await click('Join game');
  return { ...player, join };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(server, 'gameTypes').mockResolvedValue([{ type: 'some-game', minPlayers: 2, maxPlayers: 3 }]);
});

afterEach(() => void vi.useRealTimers());

describe('GameScreen', () => {
  it('lets someone join, then start the game once there are enough players', async () => {
    const { session, show, join } = await openAndJoin();
    expect(join).toHaveBeenCalledExactlyOnceWith('g', 'Ada');

    show({ ...lobby, you: 'ada', players: base.players.slice(0, 1) });
    expect(screen.queryByRole('button', { name: 'Join game' })).toBe(null);
    expect(screen.queryByRole('button', { name: 'Start game' })).toBe(null);

    show({ ...lobby, you: 'ada', players: base.players, version: 2 });
    vi.spyOn(session, 'start').mockResolvedValue(started({ version: 3 }));
    await click('Start game');
    expect(button('Move')).toBeTruthy();
  });

  it('offers to start the game even if the first request for the list of games failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.mocked(server.gameTypes).mockRejectedValueOnce(new Error('server is down'));
    const { show } = await openAndJoin();
    show({ ...lobby, you: 'ada', players: base.players, version: 2 });
    expect(screen.queryByRole('button', { name: 'Start game' })).toBe(null);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(button('Start game')).toBeTruthy();
  });

  it('lets a player move only on their turn', async () => {
    const { session, show } = await openAndJoin();
    show(started({ activePlayers: ['bob'] }));
    expect(button('Move').disabled).toBe(true);
    show(started({ activePlayers: ['ada'], version: 2 }));
    const move = vi.spyOn(session, 'move').mockResolvedValue(started({ version: 3, phase: 2 }));
    await click('Move');
    expect(move).toHaveBeenCalledExactlyOnceWith('m', 1);
    expect(button('Move').disabled).toBe(true);
  });

  it('leaves the board as it is while a move is on its way, so that a choice is not lost if it fails', async () => {
    const { session, show } = await openAndJoin();
    show(started({ activePlayers: ['ada'] }));
    let fail!: (error: Error) => void;
    vi.spyOn(session, 'move').mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await click('Move');
    expect(screen.getByText('Sending…')).toBeTruthy();
    expect(button('Move').disabled).toBe(false);
    await act(async () => fail(new Error('No connection')));
    expect(screen.queryByText('Sending…')).toBe(null);
    expect(screen.getByRole('alert').textContent).toBe('No connection');
  });

  it('never lets a spectator move', async () => {
    const { show } = await open();
    show(started({ activePlayers: ['ada'], you: null }));
    expect(button('Move').disabled).toBe(true);
    expect(screen.getByText('You are watching.')).toBeTruthy();
  });

  it('says why a move was refused, and lets the player try again', async () => {
    const { session, show } = await openAndJoin();
    show(started({ activePlayers: ['ada'] }));
    vi.spyOn(session, 'move').mockRejectedValue(new GameClientError(400, 'INVALID_MOVE', 'Not there'));
    await click('Move');
    expect(screen.getByRole('alert').textContent).toBe('Not there');
    expect(button('Move').disabled).toBe(false);
  });

  it("says so if the game doesn't exist", async () => {
    const { session } = fakeSession();
    vi.spyOn(session, 'subscribe').mockRejectedValue(new GameClientError(404, 'NOT_FOUND', 'No such game'));
    vi.spyOn(server, 'spectate').mockReturnValue(session);
    render(<GameScreen gameId="g" />);
    await act(async () => {});
    expect(screen.getByText(/Can’t open this game: No such game/)).toBeTruthy();
  });
});
