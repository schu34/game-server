import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BlackjackView, HandResult } from '@gs/game-blackjack';
import type { StartedGameView } from '@gs/sdk';
import { blackjackUi } from '../src/games/blackjack.tsx';

const result = (hand: number): HandResult => ({
  hand,
  dealer: ['AS', 'KS'],
  players: { ada: { cards: ['TH', '9H'], points: -2 } },
});

describe('the blackjack board', () => {
  it('shows every result, newest first, since one move can end several hands', () => {
    const state: BlackjackView = {
      hands: 2,
      hand: 2,
      dealer: ['AS', 'KS'],
      order: ['ada'],
      seats: { ada: { cards: ['TH', '9H'], status: 'in', score: -4 } },
      turn: null,
      history: [result(1), result(2)],
    };
    const view: StartedGameView<BlackjackView> = {
      id: 'g',
      type: 'blackjack',
      config: null,
      version: 2,
      players: [{ id: 'ada', name: 'Ada' }],
      activePlayers: [],
      deadline: null,
      outcome: { winners: ['ada'] },
      you: 'ada',
      status: 'finished',
      now: 0,
      phase: 2,
      state,
    };
    render(<blackjackUi.Board view={view} canMove={false} move={() => {}} nameOf={() => 'You'} />);
    const headings = screen.getAllByRole('heading').map((heading) => heading.textContent);
    expect(headings).toEqual(['Hand 2 result', 'Hand 1 result']);
  });
});
