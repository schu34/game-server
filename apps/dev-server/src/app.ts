import { createGameServer, GameRegistry, type GameServerOptions } from '@gs/server';
import { battleship } from '@gs/game-battleship';
import { blackjack } from '@gs/game-blackjack';
import { checkers } from '@gs/game-checkers';
import { connectFour } from '@gs/game-connect-four';
import { liarsDice } from '@gs/game-liars-dice';
import { ticTacToe } from '@gs/game-tic-tac-toe';
import { twoThirds } from '@gs/game-two-thirds';
import { undercut } from '@gs/game-undercut';

/** The one place that knows which games exist. Add new games here. */
export function buildRegistry(): GameRegistry {
  return new GameRegistry()
    .register(ticTacToe)
    .register(twoThirds)
    .register(undercut)
    .register(blackjack)
    .register(liarsDice)
    .register(connectFour)
    .register(battleship)
    .register(checkers);
}

export function buildServer(options: Omit<GameServerOptions, 'registry'> = {}) {
  return createGameServer({ registry: buildRegistry(), ...options });
}
