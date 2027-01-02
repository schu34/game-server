import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CheckersMove, CheckersState } from '@gs/game-checkers';
import { useTestServer } from '#test/test-server.ts';

const { connect } = useTestServer();

describe('checkers end to end', () => {
  it('plays a whole game knowing only the legal moves it is sent', async () => {
    const games = connect();
    const { id } = await games.create('checkers');
    const players = [
      await games.join<CheckersState, CheckersMove>(id, 'Black'),
      await games.join<CheckersState, CheckersMove>(id, 'Red'), // full, so it starts
    ];

    let game = (await players[0]!.get())!;
    let longest = 0;
    let kings = false;
    while (game.status === 'active') {
      const turn = game.activePlayers[0];
      const player = players.find(({ playerId }) => playerId === turn)!;
      const mine = (await player.get())!;
      assert.ok(mine.status === 'active');
      // Always the longest legal move, and among those the first.
      const [move] = mine.legalMoves!.sort((a, b) => b.path.length - a.path.length);
      longest = Math.max(longest, move!.path.length);
      game = await player.move(move!, mine.phase);
      assert.ok(game.status !== 'lobby');
      kings ||= game.state.board.flat().some((piece) => piece === 'B' || piece === 'R');
    }

    assert.ok(game.status === 'finished' && game.outcome);
    assert.ok(longest > 2, 'nobody jumped twice in one move');
    assert.ok(kings, 'nobody got a king');
  });
});
