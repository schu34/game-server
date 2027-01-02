import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cellsOf, type BattleshipMove, type BattleshipView, type Fleet, type Ship } from '@gs/game-battleship';
import type { StartedGameView, GameView } from '@gs/sdk';
import { useTestServer } from '#test/test-server.ts';

const { connect } = useTestServer();

const fleetAt = (firstRow: number): Fleet => ({
  carrier: { row: firstRow, column: 0, direction: 'across' },
  battleship: { row: firstRow + 1, column: 0, direction: 'across' },
  cruiser: { row: firstRow + 2, column: 0, direction: 'across' },
  submarine: { row: firstRow + 3, column: 0, direction: 'across' },
  destroyer: { row: firstRow + 4, column: 0, direction: 'across' },
});

function started(view: GameView<BattleshipView> | null): StartedGameView<BattleshipView> {
  assert.ok(view && view.status !== 'lobby');
  return view;
}

describe('battleship end to end', () => {
  it('places both fleets at once, then takes turns to the end without giving the ships away', async () => {
    const games = connect();
    const { id } = await games.create('battleship');
    const ann = await games.join<BattleshipView, BattleshipMove>(id, 'Ann');
    const ben = await games.join<BattleshipView, BattleshipMove>(id, 'Ben');
    const spectator = games.spectate<BattleshipView>(id);
    const annFleet = fleetAt(0);
    const benFleet = fleetAt(5);

    // Both choose from the view they had before either placed, as two people really would.
    const { phase } = started(await ann.get());
    await Promise.all([ann.move({ ships: annFleet }, phase), ben.move({ ships: benFleet }, phase)]);

    const targets = (Object.keys(benFleet) as Ship[]).flatMap((ship) => cellsOf(ship, benFleet[ship]));
    for (const [i, target] of targets.entries()) {
      const seen = started(await ann.get());
      assert.deepEqual(seen.activePlayers, [ann.playerId]);
      assert.deepEqual(seen.state.fleets, { [ann.playerId]: annFleet, [ben.playerId]: null });
      assert.deepEqual(started(await spectator.get()).state.fleets, { [ann.playerId]: null, [ben.playerId]: null });
      const after = started(await ann.move({ fire: target }, seen.phase));
      assert.equal(after.state.shots[ann.playerId]!.at(-1)!.hit, true);
      if (after.status === 'finished') break;
      const row = 9 - Math.floor(i / 10); // below Ann's ships, so Ben always misses
      await ben.move({ fire: { row, column: i % 10 } }, after.phase);
    }

    const end = started(await spectator.get());
    assert.equal(end.status, 'finished');
    assert.deepEqual(end.outcome, { winners: [ann.playerId] });
    assert.deepEqual(end.state.fleets, { [ann.playerId]: annFleet, [ben.playerId]: benFleet });
  });
});
