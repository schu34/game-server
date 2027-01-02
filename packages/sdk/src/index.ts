/**
 * @gs/sdk — the contract between the generic game server and individual games.
 *
 * A game is a set of PURE functions over JSON-serializable state. Games do no I/O,
 * read no clocks, and keep no hidden module-level state; the server owns storage,
 * auth, turn enforcement, and transport.
 *
 * Declare state/config with `type` aliases (not `interface`) so TypeScript can
 * check them against `Json`.
 */

import type { Options } from '#src/options.ts';
import { withPhaseTimer, type PhaseTimer, type TimedState } from '#src/phase-timer.ts';

/** Any JSON value. Read-only, so code that handles a value of unknown shape can't change it by accident. */
export type Json = null | boolean | number | string | readonly Json[] | JsonObject;
export type JsonObject = { readonly [key: string]: Json };

export type PlayerId = string;

/** A failure. `code` is only set by `notYourTurn`: without it, the server reports an invalid move or config. */
export type Failure = { ok: false; error: string; code?: typeof ErrorCode.NOT_YOUR_TURN };
export type Result<TValue> = { ok: true; value: TValue } | Failure;
export const ok = <TValue>(value: TValue): Result<TValue> => ({ ok: true, value });
export const err = (error: string): Failure => ({ ok: false, error });
/** For `parseMove`: this player can't make this move now, though another player could, or they could later. */
export const notYourTurn = (error = 'It is not your turn'): Failure => ({
  ok: false,
  error,
  code: ErrorCode.NOT_YOUR_TURN,
});

/** `parseConfig` for games that take no config: accepts a missing or null config, rejects anything else. */
export const noConfig = (input: unknown): Result<null> =>
  input === undefined || input === null ? ok(null) : err('This game takes no config');

export type Outcome = { readonly winners: readonly PlayerId[] } | { readonly draw: true };

declare const secret: unique symbol;
/**
 * What `seededRandom` (`@gs/sdk/random`) makes its results from. SECRET: anyone who has it can work out every roll and
 * card. It's a string with a type of its own, so that no other string, which players might know, is used by mistake.
 */
export type Seed = string & { readonly [secret]: true };

export type SetupContext<TConfig> = {
  /** Players in join order. */
  players: PlayerId[];
  /** Config as returned by `parseConfig`. */
  config: TConfig;
  /** Random and different for each game. If state keeps it, `view` must leave it out: the server won't send it. */
  seed: Seed;
  /** Server time (epoch ms) when the game started. Games never read clocks themselves. */
  now: number;
};

/** Context the server passes to state transitions. */
export type TransitionContext = {
  /** Server time (epoch ms). Store it in state if you need it later (e.g. a round start time). */
  now: number;
};

/**
 * @typeParam TState  The game's JSON-serializable state.
 * @typeParam TMove   A validated move, as produced by `parseMove`. JSON, because the server
 *                    saves it in the game's move log.
 * @typeParam TConfig The game's validated config, as produced by `parseConfig`.
 */
export interface GameDefinition<TState extends Json = Json, TMove extends Json = Json, TConfig extends Json = Json> {
  /** Unique identifier, e.g. "tic-tac-toe". */
  type: string;
  minPlayers: number;
  maxPlayers: number;

  /**
   * Validate untrusted config from the create-game request (`undefined` when none was sent).
   * `defineOptions` makes it from a description of the options, and games without config can use `noConfig`. The result is sent to everyone, spectators included: don't put secrets in it.
   */
  parseConfig(input: unknown): Result<TConfig>;

  /**
   * Describes what `parseConfig` accepts, so that clients can offer the choices without knowing the game. The server only
   * passes it on. Use `defineOptions` for both, so that they agree.
   */
  options?: Options;

  /** Build the initial state once the game starts. */
  setup(ctx: SetupContext<TConfig>): TState;

  /**
   * Validate an untrusted move from a client and turn it into a typed `TMove`.
   * Check its shape, whether it's legal in this state (e.g. the cell is empty), and whether `player` may make
   * it now. The server has only checked that they are in this game and that it's still going, so ANY PLAYER'S
   * MOVE GETS HERE, whichever player's turn it is: return `notYourTurn()` if it isn't theirs. `defineTurnBasedGame` and
   * `defineSimultaneousGame` do that check for you.
   *
   * An error becomes a 400 response (403 for `notYourTurn`), and `applyMove` is not called.
   * Return only the fields the move needs, not `input` itself: the result is saved with the game.
   */
  parseMove(input: unknown, state: TState, player: PlayerId): Result<TMove>;

  /**
   * The ONLY state transition: apply a move that `parseMove` accepted and return the next state.
   * Must be pure (return a new value; do not rely on side effects). It may still return an
   * error for rules that are easier to check while applying.
   *
   * Simultaneous moves: record the player's commitment in state (e.g. `pending[player]`)
   * and, when the last commitment arrives, resolve the round in the same call.
   * See `defineSimultaneousGame` for a helper that does this for you.
   */
  applyMove(state: TState, move: TMove, player: PlayerId, ctx: TransitionContext): Result<TState>;

  /**
   * Timing primitive: when (epoch ms) this game next wants `onDeadline` called, or null.
   * Derived from state, so the server can always reschedule timers (e.g. after a restore).
   * Re-evaluated after every change; if the state moves the deadline, the old one is dropped.
   * Anything but a finite number or null is a bug: the change is rejected and nothing is saved.
   * Once it has passed, moves are rejected until `onDeadline` has run.
   */
  deadline?(state: TState): number | null;

  /**
   * Called by the server once `deadline(state)` has passed (required if `deadline` is defined).
   * Decide what time running out means for your game: skip a turn, auto-resolve a round,
   * forfeit a player... Must return a state whose deadline has moved on (or is null).
   */
  onDeadline?(state: TState, ctx: TransitionContext): TState;

  /**
   * Every way this player could take their turn now, each written as a client would send it, so that `parseMove` accepts
   * it. Empty if there are none, such as when it isn't their turn (`defineTurnBasedGame` sees to that). Leave out what
   * they can do at any time, such as resigning: clients know about that, and with it in the list, `startGame` and
   * `playMove` couldn't tell when a player is stuck.
   *
   * Optional: leave it out if there are too many to list. The server sends the list to that player with their view,
   * so clients don't need to know the rules. It DOESN'T go through `view`: the list, or a move missing from it, must
   * not give away anything the player can't see. If this throws, the server logs it and sends the view without the list.
   */
  legalMoves?(state: TState, player: PlayerId): Json[];

  /**
   * Who the game is waiting for: whose turn it is, or everyone still to decide in a simultaneous phase.
   * It tells clients whose move it is, but doesn't decide who may move: `parseMove` does.
   *
   * Until the game is over, this must name at least one player, even if there is a deadline. The server
   * treats anything else as a bug: the change is rejected and nothing is saved. For a pause between rounds,
   * wait for every player to say they're ready, with a deadline in case someone doesn't.
   * Note: this list is public.
   */
  activePlayers(state: TState): PlayerId[];

  /**
   * A number for the point in the game that a move is made for. Clients send back the one they were
   * looking at, and the server rejects the move if it has changed, so a late move can't count for a later
   * turn or round. Note: this number is public.
   *
   * Defaults to the game's version, which changes with every move: right whenever one player acts at a time.
   * Define it if several players can act at once, or someone can act out of turn (a draw offer shouldn't
   * invalidate the move the other player is choosing), so that they don't get in each other's way. It must
   * then never return to an earlier value once moves made for that one should no longer count. A round
   * number works; whose turn it is doesn't. `defineSimultaneousGame` does this for you.
   */
  phase?(state: TState): number;

  /** Read-only "is the game over?" query. Return null while the game continues. */
  outcome(state: TState): Outcome | null;

  /**
   * Redact state for a viewer (`null` = spectator / public stream).
   * Every state the server sends out goes through this.
   * Defaults to the full state — ANY GAME WITH HIDDEN INFORMATION MUST IMPLEMENT THIS.
   */
  view?(state: TState, viewer: PlayerId | null): Json;
}

export type GameSpec<TState extends Json, TMove extends Json, TConfig extends Json = Json> = GameDefinition<
  TState,
  TMove,
  TConfig
> & {
  /**
   * Limits the time for each phase. The clock starts again when `phase` changes, so a move that doesn't change it
   * (one of several players deciding, or a draw offer) leaves the time running. Without `phase`, every move starts it.
   * The state must include `turnEndsAt` (see `TimedState`). It replaces `deadline` and `onDeadline`:
   * defining either of those too throws an error.
   */
  phaseTimer?: [TState] extends [TimedState] ? PhaseTimer<TState> : never;
};

/** Defines a game from its rules: everything in `GameDefinition`, and optionally a `phaseTimer`. */
export function defineGame<TState extends Json, TMove extends Json = Json, TConfig extends Json = Json>(
  spec: GameSpec<TState, TMove, TConfig>,
): GameDefinition<TState, TMove, TConfig> {
  const { phaseTimer, ...definition } = spec;
  return phaseTimer ? withPhaseTimer(definition, phaseTimer) : definition;
}

// ---------------------------------------------------------------------------
// Wire protocol types shared by the server and clients.
// ---------------------------------------------------------------------------

export type GameStatus = 'lobby' | 'active' | 'finished';

export type PublicPlayer = { id: PlayerId; name: string };

type GameViewBase = {
  id: string;
  type: string;
  /** The game's settings, as its `parseConfig` returned them. */
  config: Json;
  /** Increments on every change (join, start, move). */
  version: number;
  players: PublicPlayer[];
  /** Who the game is waiting for. Other players may still be allowed some moves, such as resigning. */
  activePlayers: PlayerId[];
  /** When the game's current deadline expires (epoch ms, server time), if it has one. For countdowns, use it with `now`. */
  deadline: number | null;
  outcome: Outcome | null;
  /** The player this view was rendered for, or null for spectators. */
  you: PlayerId | null;
};

/** A game still waiting for players. It has no state yet: `setup` runs when the game starts. */
export type LobbyGameView = GameViewBase & { status: 'lobby' };

/**
 * A game that has started. `state` has already been passed through the game's `view`.
 * `TState` is what that view returns, and `TMove` what a client sends; the wire carries plain JSON, so they are the
 * client's claim.
 */
export type StartedGameView<TState extends Json = Json, TMove extends Json = Json> = GameViewBase & {
  status: 'active' | 'finished';
  /**
   * Server time (epoch ms) when this view was made. `deadline - now` is the time left, whatever the client's own
   * clock says. It differs each time the game is read, even if nothing has changed.
   */
  now: number;
  /** Send this back as `expectedPhase` with a move chosen from this view. */
  phase: number;
  state: TState;
  /**
   * Every way you can take your turn now, ready to send. Empty if there are none, or the game is over. It doesn't have
   * what you can do at any time, such as resigning. Left out for spectators, by games that don't list their moves, and if
   * the game failed to list them.
   */
  legalMoves?: TMove[];
};

/** What any client sees of a game. Check `status` to narrow it: only started games have `state`. */
export type GameView<TState extends Json = Json, TMove extends Json = Json> =
  LobbyGameView | StartedGameView<TState, TMove>;

export type JoinResponse = { playerId: PlayerId; key: string; game: GameView };

export type GameTypeInfo = {
  type: string;
  minPlayers: number;
  maxPlayers: number;
  /** The options its config takes. Left out by games that don't describe them, or take none. */
  options?: Options;
};

/**
 * Error codes the server can return. An object rather than a TS `enum`, because enums
 * aren't erasable syntax and Node's type stripping rejects them. The values are the
 * strings sent on the wire, so clients can compare against either.
 */
export const ErrorCode = {
  NOT_FOUND: 'NOT_FOUND',
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  INVALID_MOVE: 'INVALID_MOVE',
  INVALID_REQUEST: 'INVALID_REQUEST',
  CONFLICT: 'CONFLICT',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export type ErrorResponse = { error: { code: ErrorCode; message: string } };

export * from '#src/options.ts';
export type { PhaseTimer, TimedState } from '#src/phase-timer.ts';
export * from '#src/simultaneous.ts';
export * from '#src/turn-based.ts';
export * from '#src/validate.ts';
