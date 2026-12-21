import type { GameView } from '@gs/sdk';
import type { GameManager } from '../../src/index.ts';

/** Make a move as a player who has just looked at the game. */
export async function moveNow(manager: GameManager, id: string, key: string, move: unknown): Promise<GameView> {
  const game = await manager.get(id);
  return manager.move(id, key, move, game.status === 'lobby' ? 0 : game.phase);
}
