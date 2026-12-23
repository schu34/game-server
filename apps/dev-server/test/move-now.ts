import assert from 'node:assert/strict';
import type { PlayerSession } from '@gs/client';
import type { GameView, Json } from '@gs/sdk';

/** Make a move as a player who has just looked at the game. */
export async function moveNow<TState extends Json, TMove extends Json>(
  player: PlayerSession<TState, TMove>,
  move: TMove,
): Promise<GameView<TState>> {
  const game = (await player.get())!;
  assert.ok(game.status !== 'lobby', 'the game has not started');
  return player.move(move, game.phase);
}
