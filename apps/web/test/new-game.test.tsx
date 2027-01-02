import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GameClientError, GameServer } from '@gs/client';
import { defineGameUi } from '../src/game-ui.ts';
import { games } from '../src/games.ts';
import { NewGame } from '../src/NewGame.tsx';
import { server } from '../src/server.ts';

games['some-game'] = defineGameUi({ title: 'Some game', summary: '', Board: () => null });

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const submit = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Create game' })));

describe('NewGame', () => {
  beforeEach(async () => {
    localStorage.clear();
    vi.spyOn(server, 'gameTypes').mockResolvedValue([
      {
        type: 'some-game',
        minPlayers: 2,
        maxPlayers: 2,
        options: {
          rounds: { type: 'integer', label: 'Rounds', min: 1, max: 9, default: 3 },
          wild: { type: 'boolean', label: 'Wild', default: true },
          timeMs: { type: 'timeLimit', label: 'Time' },
        },
      },
    ]);
    render(<NewGame type="some-game" />);
    await act(async () => {});
  });

  it("makes a form from the server's description of the options, then creates the game and opens it", async () => {
    const create = vi
      .spyOn(server, 'create')
      .mockResolvedValue({ id: 'g' } as Awaited<ReturnType<GameServer['create']>>);
    vi.spyOn(server, 'join').mockResolvedValue(server.session('g', { playerId: 'p', key: 'k' }));
    const openPage = vi.spyOn(location, 'assign').mockImplementation(() => {});
    expect(field('Rounds (1–9)').value).toBe('3');
    expect(field('Wild').checked).toBe(true);

    type('Your name', 'Ada');
    type('Rounds (1–9)', '5');
    fireEvent.click(field('Wild'));
    type('Time, in seconds', '20');
    await submit();
    expect(create).toHaveBeenCalledExactlyOnceWith('some-game', { rounds: 5, wild: false, timeMs: 20_000 });
    expect(openPage).toHaveBeenCalledExactlyOnceWith('/?game=g');
  });

  it("doesn't send a form with a number out of range", async () => {
    const create = vi.spyOn(server, 'create');
    type('Your name', 'Ada');
    type('Rounds (1–9)', '10');
    await submit();
    expect(create).not.toHaveBeenCalled();
  });

  it('says why the server refused, and lets the player try again', async () => {
    vi.spyOn(server, 'create').mockRejectedValue(new GameClientError(400, 'INVALID_REQUEST', 'Too many rounds'));
    type('Your name', 'Ada');
    await submit();
    expect(screen.getByRole('alert').textContent).toBe('Too many rounds');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create game' }).disabled).toBe(false);
  });
});
