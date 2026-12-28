/**
 * defineTurnBasedGame: for games where one player acts at a time.
 *
 * You say whose turn it is, and this helper rejects everyone else's moves. With `turnTimer`, it also limits how
 * long they have. It produces an ordinary GameDefinition; the server needs no special support for it.
 *
 * If a player may ever move out of turn (to resign, or answer a draw offer), use `defineGame` and check the
 * turn in `parseMove` yourself, with `notYourTurn`.
 */
import {
  notYourTurn,
  ok,
  type GameDefinition,
  type Json,
  type PlayerId,
  type Result,
  type TransitionContext,
} from './index.ts';

/** What the state of a game with a `turnTimer` must include. */
export type TimedState = {
  /**
   * When the current turn runs out (epoch ms), or null for no limit. The helper sets it, so the game never needs to:
   * start with null in `setup`, then leave it alone. Clients get it as `GameView.deadline`.
   */
  turnEndsAt: number | null;
};

export type TurnTimer<TState extends Json> = {
  /** How long the player whose turn it is has to move, in ms, or null for no limit. Usually from the config. */
  limitMs(state: TState): number | null;

  /**
   * `player` ran out of time. Return the next state: they lose, pass, or have a move made for them.
   * If the game isn't over, the next turn gets its own time limit.
   */
  onTimeout(state: TState, player: PlayerId, ctx: TransitionContext): TState;
};

export type TurnBasedGameDefinition<TState extends Json, TMove extends Json, TConfig extends Json = Json> = Omit<
  GameDefinition<TState, TMove, TConfig>,
  'activePlayers' | 'phase'
> & {
  /** Whose turn it is. Not asked once `outcome` says the game is over; until then, null is a bug. */
  turn(state: TState): PlayerId | null;

  /**
   * Limits the time for each move. Every move starts the clock again, even one that keeps the turn.
   * The state must include `turnEndsAt` (see `TimedState`). It replaces `deadline` and `onDeadline`: defining either of
   * those too throws an error.
   */
  turnTimer?: [TState] extends [TimedState] ? TurnTimer<TState> : never;
};

/** `parseMove` is only called for the player whose turn it is. */
export function defineTurnBasedGame<TState extends Json, TMove extends Json = Json, TConfig extends Json = Json>(
  spec: TurnBasedGameDefinition<TState, TMove, TConfig>,
): GameDefinition<TState, TMove, TConfig> {
  const { turn, turnTimer, ...rest } = spec;
  const activePlayers = (state: TState): PlayerId[] => {
    const player = spec.outcome(state) ? null : turn(state);
    return player === null ? [] : [player];
  };
  const definition: GameDefinition<TState, TMove, TConfig> = {
    ...rest,
    activePlayers,
    parseMove: (input, state, player) =>
      activePlayers(state).includes(player) ? spec.parseMove(input, state, player) : notYourTurn(),
  };
  if (!turnTimer) return definition;
  if (spec.deadline || spec.onDeadline) {
    throw new Error(`${spec.type}: a timer replaces deadline and onDeadline, so don't define those too`);
  }
  return withTurnTimer(definition, turnTimer);
}

/** Sets `turnEndsAt` on every state the game returns, and calls `onTimeout` when it passes. */
function withTurnTimer<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  timer: TurnTimer<TState>,
): GameDefinition<TState, TMove, TConfig> {
  const startClock = (state: TState, now: number): TState => {
    const limit = game.outcome(state) ? null : timer.limitMs(state);
    const time: TimedState = { turnEndsAt: limit === null ? null : now + limit };
    return Object.assign({}, state, time);
  };
  return {
    ...game,
    setup: (ctx) => startClock(game.setup(ctx), ctx.now),
    applyMove(state, move, player, ctx): Result<TState> {
      const result = game.applyMove(state, move, player, ctx);
      return result.ok ? ok(startClock(result.value, ctx.now)) : result;
    },
    // `turnTimer`'s type only allows it when the state has `turnEndsAt`.
    deadline: (state) => (state as TState & TimedState).turnEndsAt,
    onDeadline(state, ctx) {
      const [player] = game.activePlayers(state) as [PlayerId]; // there is no deadline once the game is over
      return startClock(timer.onTimeout(state, player, ctx), ctx.now);
    },
  };
}

/**
 * Who plays after `player`, going round `order` and back to the start. `order` has each player once, and keeps
 * those who are out: `canPlay` skips players who can't take a turn. If nobody else can play, it's `player` again; if `player` can't either, that's a bug in the
 * game, so it throws.
 */
export function nextPlayer(
  order: readonly PlayerId[],
  player: PlayerId,
  canPlay: (player: PlayerId) => boolean = () => true,
): PlayerId {
  const index = order.indexOf(player);
  if (index === -1) throw new Error(`Player ${player} is not in the turn order`);
  const next = [...order.slice(index + 1), ...order.slice(0, index + 1)].find((candidate) => canPlay(candidate));
  if (next === undefined) throw new Error('No player can take the next turn');
  return next;
}
