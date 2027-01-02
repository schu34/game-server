/**
 * The time limits behind `phaseTimer` in `defineGame`, `turnTimer` in `defineTurnBasedGame` and `timeLimitMs` in
 * `defineSimultaneousGame`.
 */
import { ok, type GameDefinition, type Json, type PlayerId, type Result, type TransitionContext } from '#src/index.ts';

/** What the state of a game with a `phaseTimer` or `turnTimer` must include. */
export type TimedState = {
  /**
   * When the current turn or phase runs out (epoch ms), or null for no limit. The timer sets it, so the game never
   * needs to: start with null in `setup`, then leave it alone. Clients get it as `GameView.deadline`.
   */
  turnEndsAt: number | null;
};

export type PhaseTimer<TState extends Json> = {
  /** How long the phase that is starting may take, in ms, or null for no limit. Usually from the config. */
  limitMs(state: TState): number | null;

  /**
   * Time ran out while the game was waiting for `missing`. Return the next state: they lose, pass, or have a move
   * made for them. If the game isn't over, what comes next gets its own time limit, and `phase` must have changed:
   * otherwise a late move, chosen before time ran out, still counts.
   */
  onTimeout(state: TState, missing: PlayerId[], ctx: TransitionContext): TState;
};

/** Sets `turnEndsAt` on every state the game returns, and calls `onTimeout` when it passes. */
export function withPhaseTimer<TState extends Json, TMove extends Json, TConfig extends Json>(
  game: GameDefinition<TState, TMove, TConfig>,
  timer: PhaseTimer<TState>,
): GameDefinition<TState, TMove, TConfig> {
  if (game.deadline || game.onDeadline) {
    throw new Error(`${game.type}: a timer replaces deadline and onDeadline, so don't define those too`);
  }

  // The option's type only allows a timer when the state has `turnEndsAt`.
  // Games saved before the game had a timer don't have it, so their current phase has no limit.
  const endOf = (state: TState) => (state as TState & Partial<TimedState>).turnEndsAt ?? null;
  const withEnd = (state: TState, turnEndsAt: number | null): TState => Object.assign({}, state, { turnEndsAt });
  const startClock = (state: TState, now: number): TState => {
    const limit = game.outcome(state) ? null : timer.limitMs(state);
    return withEnd(state, limit === null ? null : now + limit);
  };
  // Without `phase`, every move starts a new one.
  const samePhase = (a: TState, b: TState) => game.phase !== undefined && game.phase(a) === game.phase(b);

  return {
    ...game,
    setup: (ctx) => startClock(game.setup(ctx), ctx.now),
    applyMove(state, move, player, ctx): Result<TState> {
      const result = game.applyMove(state, move, player, ctx);
      if (!result.ok) return result;
      const next = result.value;
      const keepClock = !game.outcome(next) && samePhase(state, next);
      return ok(keepClock ? withEnd(next, endOf(state)) : startClock(next, ctx.now));
    },
    deadline: endOf,
    onDeadline: (state, ctx) => startClock(timer.onTimeout(state, game.activePlayers(state), ctx), ctx.now),
  };
}
