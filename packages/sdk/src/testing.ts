/** @gs/sdk/testing — for testing a game's rules directly, calling it as the server does. */
import type { GameDefinition, Json, PlayerId, Result } from './index.ts';

/** The value of a successful result. Throws the error of a failed one. */
export function unwrap<TValue>(result: Result<TValue>): TValue {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** Parse the config (`undefined` for the defaults) and set up a game. Throws if the config is invalid. */
export function startGame<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  players: PlayerId[],
  config?: unknown,
  { seed = 'seed', now = 0 }: { seed?: string; now?: number } = {},
): TState {
  return game.setup({ players, config: unwrap(game.parseConfig(config)), seed, now });
}

/** Parse a move as a client would send it, apply it, and return the next state. Throws if the game rejects it. */
export function playMove<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  state: TState,
  player: PlayerId,
  input: unknown,
  now = 0,
): TState {
  return unwrap(game.applyMove(state, unwrap(game.parseMove(input, state, player)), player, { now }));
}
