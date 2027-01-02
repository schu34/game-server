import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ticTacToe, type TicTacToeState } from '@gs/game-tic-tac-toe';
import { playMove, startGame } from '@gs/sdk/testing';
import type { PlayerId, StartedGameView } from '@gs/sdk';
import { ticTacToeUi } from '#src/games/tic-tac-toe.tsx';

const start = () => startGame(ticTacToe, ['ada', 'bob'], { playerTimeMs: 90_000 });

/** Show the board as the server would send it to this player, or to a spectator. */
function show(state: TicTacToeState, you: PlayerId | null) {
  const move = vi.fn();
  const over = ticTacToe.outcome(state) !== null;
  const view: StartedGameView = {
    id: 'g',
    type: 'tic-tac-toe',
    config: null,
    version: 2,
    players: [],
    activePlayers: ticTacToe.activePlayers(state),
    deadline: null,
    outcome: ticTacToe.outcome(state),
    you,
    status: over ? 'finished' : 'active',
    now: 0,
    phase: 0,
    state,
    ...(you === null ? {} : { legalMoves: over ? [] : ticTacToe.legalMoves!(state, you) }),
  };
  const canMove = you !== null && view.activePlayers.includes(you);
  render(<ticTacToeUi.Board view={view} canMove={canMove} move={move} nameOf={(player) => player} />);
  return move;
}
const resignButton = () => screen.queryByRole('button', { name: 'Resign' });
const corner = () => screen.getByRole('button', { name: /^Row 1, column 1/ });

describe('the tic-tac-toe board', () => {
  it('lets the player whose turn it is take a cell or resign', () => {
    const move = show(start(), 'ada');
    fireEvent.click(corner());
    fireEvent.click(resignButton()!);
    expect(move.mock.calls).toEqual([[{ cell: 0 }], [{ resign: true }]]);
  });

  it('only lets the other player resign', () => {
    const move = show(start(), 'bob');
    fireEvent.click(corner());
    fireEvent.click(resignButton()!);
    expect(move.mock.calls).toEqual([[{ resign: true }]]);
  });

  it('offers a spectator nothing', () => {
    show(start(), null);
    expect(resignButton()).toBe(null);
  });

  it('says who resigned', () => {
    show(playMove(ticTacToe, start(), 'bob', { resign: true }), 'ada');
    expect(screen.getByText('bob resigned.')).toBeTruthy();
    expect(resignButton()).toBe(null);
  });

  it("shows a player's time left while it is not running", () => {
    const notes = (state: TicTacToeState) => ['ada', 'bob'].map((player) => ticTacToeUi.playerNote!(state, player));
    const state = playMove(ticTacToe, start(), 'ada', { cell: 4 }, 30_000);
    expect(notes(state)).toEqual(['X, 1:00 left', 'O']);
    expect(notes(playMove(ticTacToe, state, 'ada', { resign: true }, 35_000))).toEqual([
      'X, 1:00 left',
      'O, 1:25 left',
    ]);
  });
});
