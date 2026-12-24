/**
 * defineTurnBasedGame: for games where one player acts at a time.
 *
 * You say whose turn it is, and this helper rejects everyone else's moves. It produces an ordinary
 * GameDefinition; the server needs no special support for it.
 *
 * If a player may ever move out of turn (to resign, or answer a draw offer), use `defineGame` and check the
 * turn in `parseMove` yourself, with `notYourTurn`.
 */
import { notYourTurn, type GameDefinition, type Json, type PlayerId } from './index.ts';

export type TurnBasedGameDefinition<TState extends Json, TMove extends Json, TConfig extends Json = Json> = Omit<
  GameDefinition<TState, TMove, TConfig>,
  'activePlayers' | 'phase'
> & {
  /** Whose turn it is. Not asked once `outcome` says the game is over. Null if it's nobody's, which needs a deadline. */
  turn(state: TState): PlayerId | null;
};

/** `parseMove` is only called for the player whose turn it is. */
export function defineTurnBasedGame<TState extends Json, TMove extends Json = Json, TConfig extends Json = Json>(
  spec: TurnBasedGameDefinition<TState, TMove, TConfig>,
): GameDefinition<TState, TMove, TConfig> {
  const { turn, ...rest } = spec;
  const activePlayers = (state: TState): PlayerId[] => {
    const player = spec.outcome(state) ? null : turn(state);
    return player === null ? [] : [player];
  };
  return {
    ...rest,
    activePlayers,
    parseMove: (input, state, player) =>
      activePlayers(state).includes(player) ? spec.parseMove(input, state, player) : notYourTurn(),
  };
}
