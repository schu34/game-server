import { describe, expect, it } from 'vitest';
import { battleship } from '@gs/game-battleship';
import { startGame, unwrap } from '@gs/sdk/testing';
import { canPlace, randomFleet } from '../src/games/battleship/fleet.ts';

describe('placing ships', () => {
  it('offers only squares where the ship fits', () => {
    const fleet = { destroyer: { row: 0, column: 0, direction: 'across' } } as const;
    expect(canPlace(fleet, 'carrier', { row: 0, column: 1, direction: 'down' }), 'overlaps').toBe(false);
    expect(canPlace(fleet, 'carrier', { row: 0, column: 2, direction: 'down' })).toBe(true);
    expect(canPlace(fleet, 'carrier', { row: 6, column: 5, direction: 'down' }), 'off the board').toBe(false);
    expect(canPlace(fleet, 'destroyer', { row: 0, column: 1, direction: 'across' }), 'it can move').toBe(true);
  });

  it('makes random fleets that the game accepts', () => {
    const state = startGame(battleship, ['ada', 'bob']);
    for (let i = 0; i < 50; i++) unwrap(battleship.parseMove({ ships: randomFleet() }, state, 'ada'));
  });
});
