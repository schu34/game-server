/** @gs/sdk/testing — for testing a game's rules directly, calling it as the server does. It doesn't check that states are
 * JSON, or refuse moves after a deadline: the server does. */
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
  return checkPhase(game, game.setup({ players, config: unwrap(game.parseConfig(config)), seed, now }));
}

/** Parse a move as a client would send it, apply it, and return the next state. Throws if the game rejects it. */
export function playMove<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  state: TState,
  player: PlayerId,
  input: unknown,
  now = 0,
): TState {
  return checkPhase(game, unwrap(game.applyMove(state, unwrap(game.parseMove(input, state, player)), player, { now })));
}

/**
 * Play each player's move in this order, all chosen from the same view, as when players decide at the same time.
 * Throws if the server would refuse one because an earlier move changed the game's `phase`, or ended the game.
 */
export function playTogether<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  state: TState,
  moves: { readonly [player: PlayerId]: unknown },
  now = 0,
): TState {
  let next = state;
  for (const [i, [player, input]] of Object.entries(moves).entries()) {
    if (game.outcome(next)) throw new Error(`The server would refuse ${player}'s move: the game is over`);
    const samePhase = i === 0 || (game.phase !== undefined && game.phase(next) === game.phase(state));
    if (!samePhase) throw new Error(`The server would refuse ${player}'s move: an earlier one changed the phase`);
    next = playMove(game, next, player, input, now);
  }
  return next;
}

/** Without `phase`, each move makes the server refuse the ones that other players were choosing at the time. */
function checkPhase<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  state: TState,
): TState {
  if (game.outcome(state)) return state; // the server doesn't ask who is active once the game is over
  const waitingFor = game.activePlayers(state);
  if (waitingFor.length > 1 && !game.phase) {
    throw new Error(`${game.type} is waiting for ${waitingFor.join(' and ')} at once, so it must define phase`);
  }
  return state;
}
