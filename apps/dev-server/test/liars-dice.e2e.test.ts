import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LiarsDiceMove, LiarsDiceState, LiarsDiceView } from '@gs/game-liars-dice';
import type { GameView } from '@gs/sdk';
import { MemoryStore, type StartedRecord } from '@gs/server';
import { useTestServer } from '#test/test-server.ts';

const store = new MemoryStore();
const { connect } = useTestServer({ store });

/** Raise the last bid by one die until it claims more than half the table, then call. */
function choose({ bids, diceLeft, yourDice }: LiarsDiceView): LiarsDiceMove {
  const inPlay = Object.values(diceLeft).reduce((sum, n) => sum + n, 0);
  const last = bids.at(-1);
  if (last && last.quantity > inPlay / 2) return { action: 'liar' };
  return { action: 'bid', quantity: (last?.quantity ?? 0) + 1, face: yourDice[0]! };
}

function assertNoLeaks(view: GameView<LiarsDiceView>, real: LiarsDiceState, seed: string) {
  assert.ok(view.status !== 'lobby');
  const viewer = view.you ?? 'a spectator';
  const { yourDice, ...shared } = view.state;
  assert.deepEqual(yourDice, (view.you && real.dice[view.you]) || [], `wrong dice for ${viewer}`);
  const { seed: _seed, dice: _dice, turnEndsAt: _turnEndsAt, ...open } = real;
  assert.deepEqual(shared, open, `${viewer} was sent something else`);
  assert.ok(!JSON.stringify(view).includes(seed), `the seed leaked to ${viewer}`);
}

describe("liar's dice end to end", () => {
  it('plays until one player has dice left, never sending anyone dice they may not see', async () => {
    const games = connect();
    const { id } = await games.create('liars-dice', { dice: 3 });
    const players = [
      await games.join<LiarsDiceView, LiarsDiceMove>(id, 'Ann'),
      await games.join<LiarsDiceView, LiarsDiceMove>(id, 'Ben'),
      await games.join<LiarsDiceView, LiarsDiceMove>(id, 'Cat'),
    ];
    const spectator = games.spectate<LiarsDiceView>(id);
    await players[0]!.start();

    for (;;) {
      const { seed, state } = (await store.get(id)) as StartedRecord;
      const real = state as LiarsDiceState;
      for (const viewer of [...players, spectator]) assertNoLeaks((await viewer.get())!, real, seed);
      if (real.turn === null) break;

      // Each player decides from their own view, which is all a real client has.
      const player = players.find(({ playerId }) => playerId === real.turn)!;
      const mine = (await player.get())!;
      assert.ok(mine.status !== 'lobby');
      await player.move(choose(mine.state), mine.phase);
    }

    const end = (await spectator.get())!;
    assert.ok(end.status === 'finished');
    const left = Object.entries(end.state.diceLeft).filter(([, dice]) => dice > 0);
    assert.equal(left.length, 1);
    assert.deepEqual(end.outcome, { winners: [left[0]![0]] });
  });
});
