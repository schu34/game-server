import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BlackjackView, Card, HandResult } from '@gs/game-blackjack';
import type { StartedGameView } from '@gs/sdk';
import { blackjackUi } from '#src/games/blackjack.tsx';

const cards = (text: string): Card[] => text.split(' ');

/** Show a finished game with these hands: the dealer's cards, then each player's. */
function show(...hands: [dealer: string, ...players: string[]][]) {
  const order = hands[0]!.slice(1).map((_, i) => `p${i + 1}`);
  const history = hands.map(([dealer, ...players], i): HandResult => ({
    hand: i + 1,
    dealer: cards(dealer),
    players: Object.fromEntries(players.map((hand, p) => [order[p]!, { cards: cards(hand), points: 0 }])),
  }));
  const state: BlackjackView = {
    hands: hands.length,
    hand: hands.length,
    dealer: [],
    order,
    seats: {},
    turn: null,
    history,
  };
  const view: StartedGameView<BlackjackView> = {
    id: 'g',
    type: 'blackjack',
    config: null,
    version: 2,
    players: order.map((id) => ({ id, name: id })),
    activePlayers: [],
    deadline: null,
    outcome: { draw: true },
    you: 'p1',
    status: 'finished',
    now: 0,
    phase: 2,
    state,
  };
  return render(<blackjackUi.Board view={view} canMove={false} move={() => {}} nameOf={(player) => player} />);
}

describe('the blackjack board', () => {
  it('shows every result, newest first, since one move can end several hands', () => {
    show(['AS KS', 'TH 9H'], ['TS 9S', 'TH 8H']);
    const headings = screen.getAllByRole('heading').map((heading) => heading.textContent);
    expect(headings).toEqual(['Hand 2 result', 'Hand 1 result']);
  });

  it('says why each hand ended', () => {
    for (const [dealer, players, why] of [
      ['KD AD', ['7D AS', 'AC KC'], /The dealer had a blackjack/],
      ['TS 6S', ['AC KC', 'AH QH'], /Every player had a blackjack/],
      ['TS 6S', ['AC KC', 'TH 6H KH'], /Nobody stood/],
      ['JS 4H QD', ['JC 3H 5H', 'TH 6H KH'], /went bust with 24/],
      ['TS 4S 7S', ['JC 3H 5H', 'AH QH'], /stood on 21/],
    ] as const) {
      const { unmount } = show([dealer, ...players]);
      expect(screen.getByText(why)).toBeTruthy();
      unmount();
    }
  });
});
