/**
 * defineTurnBasedGame: for games where one player acts at a time.
 *
 * You say whose turn it is, and this helper rejects everyone else's moves. With `turnTimer`, it also limits how
 * long they have. It produces an ordinary GameDefinition; the server needs no special support for it.
 *
 * If some moves are allowed out of turn, such as resigning or answering a draw offer, say which with `outOfTurn`.
 */
import { notYourTurn, type GameDefinition, type Json, type PlayerId, type TransitionContext } from '#src/index.ts';
import { withPhaseTimer, type TimedState } from '#src/phase-timer.ts';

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
  /**
   * Is this one of the moves that a player can make whoever's turn it is, such as resigning? With this, `parseMove` is
   * called for every player, and may get a move from someone whose turn it isn't. If it accepts one that isn't
   * `outOfTurn`, the move is still refused. `legalMoves` shouldn't list these moves.
   */
  outOfTurn?(move: TMove): boolean;

  /**
   * As in `GameDefinition`. Only needed if a move out of turn can leave the game going, as a draw offer does. Without it,
   * that would make the server refuse the move that the other player is choosing, and start their clock again. It must
   * change with every turn: counting them works.
   */
  phase?(state: TState): number;

  /** Whose turn it is. Not asked once `outcome` says the game is over; until then, null is a bug. */
  turn(state: TState): PlayerId | null;

  /**
   * Limits the time for each move. Every move starts the clock again, even one that keeps the turn, unless the game has
   * a `phase` and it stays the same.
   * The state must include `turnEndsAt` (see `TimedState`). It replaces `deadline` and `onDeadline`: defining either of
   * those too throws an error.
   */
  turnTimer?: [TState] extends [TimedState] ? TurnTimer<TState> : never;
};

/** `legalMoves` is only called for the player whose turn it is, and so is `parseMove` unless there is an `outOfTurn`. */
export function defineTurnBasedGame<TState extends Json, TMove extends Json = Json, TConfig extends Json = Json>(
  spec: TurnBasedGameDefinition<TState, TMove, TConfig>,
): GameDefinition<TState, TMove, TConfig> {
  const { turn, turnTimer, outOfTurn, ...rest } = spec;
  const activePlayers = (state: TState): PlayerId[] => {
    const player = spec.outcome(state) ? null : turn(state);
    return player === null ? [] : [player];
  };
  const definition: GameDefinition<TState, TMove, TConfig> = {
    ...rest,
    activePlayers,
    parseMove(input, state, player) {
      const theirTurn = activePlayers(state).includes(player);
      if (!theirTurn && !outOfTurn) return notYourTurn();
      const parsed = spec.parseMove(input, state, player);
      return parsed.ok && !theirTurn && !outOfTurn!(parsed.value) ? notYourTurn() : parsed;
    },
  };
  if (spec.legalMoves) {
    definition.legalMoves = (state, player) =>
      activePlayers(state).includes(player) ? spec.legalMoves!(state, player) : [];
  }
  if (!turnTimer) return definition;
  const timer: TurnTimer<TState> = turnTimer;
  return withPhaseTimer(definition, {
    limitMs: (state) => timer.limitMs(state),
    onTimeout: (state, [player], ctx) => timer.onTimeout(state, player!, ctx),
  });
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
