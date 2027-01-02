import { describe, expect, it } from 'vitest';
import type { GameView, LobbyGameView, StartedGameView } from '@gs/sdk';
import { statusOf, timeLeftText } from '#src/status.ts';

const base = {
  id: 'g',
  type: 'some-game',
  config: null,
  version: 1,
  players: ['Ada', 'Bob', 'Cy'].map((name) => ({ id: name.toLowerCase(), name })),
  activePlayers: [],
  deadline: null,
  outcome: null,
  you: 'ada',
};
const lobby: LobbyGameView = { ...base, status: 'lobby' };
const started = (fields: Partial<StartedGameView>): GameView => ({
  ...base,
  status: fields.outcome ? 'finished' : 'active',
  now: 0,
  phase: 1,
  state: null,
  ...fields,
});

describe('statusOf', () => {
  it('says how many players a lobby needs', () => {
    const type = { type: 'some-game', minPlayers: 4, maxPlayers: 5 };
    expect(statusOf(lobby)).toBe('Waiting for players.');
    expect(statusOf(lobby, type)).toBe('Waiting for 1 more player.');
    expect(statusOf(lobby, { ...type, minPlayers: 2 })).toBe('Ready to start, with room for 2 more.');
  });

  it('says who the game is waiting for', () => {
    expect(statusOf(started({ activePlayers: ['bob', 'ada'] }))).toBe('Your turn.');
    expect(statusOf(started({ activePlayers: ['bob', 'cy'] }))).toBe('Waiting for Bob and Cy.');
    expect(statusOf(started({ activePlayers: ['ada'], you: null }))).toBe('Waiting for Ada.');
  });

  it('says how the game ended', () => {
    expect(statusOf(started({ outcome: { draw: true } }))).toBe('It’s a draw.');
    expect(statusOf(started({ outcome: { winners: ['ada'] } }))).toBe('You win!');
    expect(statusOf(started({ outcome: { winners: ['bob', 'ada'] } }))).toBe('You and Bob win!');
    expect(statusOf(started({ outcome: { winners: ['bob'] } }))).toBe('Bob wins.');
    expect(statusOf(started({ outcome: { winners: ['bob', 'cy'] } }))).toBe('Bob and Cy win.');
    expect(statusOf(started({ outcome: { winners: ['bob'] } }), undefined, ['ada'])).toBe(
      'You ran out of time. Bob wins.',
    );
  });
});

describe('timeLeftText', () => {
  it('has minutes once there is at least one', () => {
    expect([0, 59, 60, 65, 3600].map(timeLeftText)).toEqual([
      '0 s left',
      '59 s left',
      '1:00 left',
      '1:05 left',
      '60:00 left',
    ]);
  });
});
