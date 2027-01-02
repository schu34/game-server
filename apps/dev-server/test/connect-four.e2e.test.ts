import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GameClientError } from '@gs/client';
import type { ConnectFourMove, ConnectFourState } from '@gs/game-connect-four';
import { moveNow } from '#test/move-now.ts';
import { useTestServer } from '#test/test-server.ts';

const { connect } = useTestServer();

describe('connect 4 end to end', () => {
  it('plays a game to a win', async () => {
    const games = connect();
    const { id } = await games.create('connect-four');
    const red = await games.join<ConnectFourState, ConnectFourMove>(id, 'Red');
    const yellow = await games.join<ConnectFourState, ConnectFourMove>(id, 'Yellow'); // full, so it starts

    await assert.rejects(
      moveNow(yellow, { column: 0 }),
      (error: unknown) => error instanceof GameClientError && error.status === 403,
    );
    for (let i = 0; i < 3; i++) {
      await moveNow(red, { column: 3 });
      await moveNow(yellow, { column: 4 });
    }
    await moveNow(red, { column: 3 });

    const end = (await games.spectate<ConnectFourState>(id).get())!;
    assert.ok(end.status === 'finished');
    assert.deepEqual(end.outcome, { winners: [red.playerId] });
    assert.deepEqual(end.state.columns[3], ['red', 'red', 'red', 'red']);
  });
});
