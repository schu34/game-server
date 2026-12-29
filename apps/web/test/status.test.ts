import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GameView, LobbyGameView, StartedGameView } from '@gs/sdk';
import { statusOf } from '../src/status.ts';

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
    assert.equal(statusOf(lobby), 'Waiting for players.');
    assert.equal(statusOf(lobby, type), 'Waiting for 1 more player.');
    assert.equal(statusOf(lobby, { ...type, minPlayers: 2 }), 'Ready to start, with room for 2 more.');
  });

  it('says who the game is waiting for', () => {
    assert.equal(statusOf(started({ activePlayers: ['bob', 'ada'] })), 'Your turn.');
    assert.equal(statusOf(started({ activePlayers: ['bob', 'cy'] })), 'Waiting for Bob and Cy.');
    assert.equal(statusOf(started({ activePlayers: ['ada'], you: null })), 'Waiting for Ada.');
  });

  it('says how the game ended', () => {
    assert.equal(statusOf(started({ outcome: { draw: true } })), 'It’s a draw.');
    assert.equal(statusOf(started({ outcome: { winners: ['ada'] } })), 'You win!');
    assert.equal(statusOf(started({ outcome: { winners: ['bob', 'ada'] } })), 'You and Bob win!');
    assert.equal(statusOf(started({ outcome: { winners: ['bob'] } })), 'Bob wins.');
    assert.equal(statusOf(started({ outcome: { winners: ['bob', 'cy'] } })), 'Bob and Cy win.');
    assert.equal(
      statusOf(started({ outcome: { winners: ['bob'] } }), undefined, ['ada']),
      'You ran out of time. Bob wins.',
    );
  });
});
