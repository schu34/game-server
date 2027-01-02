import { describe, it } from 'vitest';
import { battleship } from '@gs/game-battleship';
import { startGame, unwrap } from '@gs/sdk/testing';
import { randomFleet } from '../src/games/battleship/fleet.ts';

describe('placing ships', () => {
  it('makes random fleets that the game accepts', () => {
    const state = startGame(battleship, ['ada', 'bob']);
    for (let i = 0; i < 50; i++) unwrap(battleship.parseMove({ ships: randomFleet() }, state, 'ada'));
  });
});
