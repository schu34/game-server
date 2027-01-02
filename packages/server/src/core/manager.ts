import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  ErrorCode,
  type Failure,
  type GameView,
  type JoinResponse,
  type Json,
  type PlayerId,
  type Seed,
} from '@gs/sdk';
import { findPlayerByKey, issueKey } from '#src/core/auth.ts';
import { GameError } from '#src/core/errors.ts';
import { assertJson } from '#src/core/json.ts';
import { defaultLogger, type Logger } from '#src/log.ts';
import type { GameRecord, LobbyRecord, MoveRecord, PlayerRecord, StartedRecord } from '#src/core/record.ts';
import type { AnyGameDefinition, GameRegistry } from '#src/core/registry.ts';
import { MemoryStore, type GameDeadline, type GameStore, type GameUpdate } from '#src/core/store.ts';

export type GameManagerOptions = {
  registry: GameRegistry;
  store?: GameStore;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** Where game events and background errors (deadline timers) go. Default: JSON on stdout at LOG_LEVEL. */
  logger?: Logger;
  /** How often to look in the store for deadlines, once `init` has been called. Default 5 s. */
  deadlineCheckMs?: number;
};

/** Running totals since the manager was created, for monitoring. */
export type GameCounters = { created: number; started: number; finished: number; moves: number; deadlines: number };

type Loaded = { record: GameRecord; definition: AnyGameDefinition };

/** A deadline that couldn't be applied: how many times in a row, and when to try again. */
type DeadlineFailure = { count: number; retryAt: number };

/** A deadline timer, and the version of the record it was armed from. */
type ArmedTimer = { version: number; timeout: NodeJS.Timeout };

const MAX_NAME_LENGTH = 40;
/**
 * How many moves the log keeps. It is part of the record, which is loaded on every request, and a game may allow any
 * number of moves (such as changing a decision). So without a limit, one player could make a game ever slower to load.
 */
const MAX_LOGGED_MOVES = 1000;
/** setTimeout's ceiling (~24.8 days). Longer deadlines are re-checked when this fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** The longest wait before retrying a deadline that keeps failing. */
const MAX_RETRY_MS = 10 * 60_000;

/**
 * Transport-agnostic game orchestration: lifecycle, auth, late-move checks,
 * deadline timers, and change notification. Knows nothing about any specific game.
 */
export class GameManager {
  readonly #registry: GameRegistry;
  readonly #now: () => Date;
  readonly #events = new EventEmitter();
  readonly #store: GameStore;
  readonly #timers = new Map<string, ArmedTimer>();
  readonly #log: Logger;
  readonly #deadlineCheckMs: number;
  readonly #deadlineFailures = new Map<string, DeadlineFailure>();
  #watcher: NodeJS.Timeout | undefined;
  #closed = false;
  readonly #counters: GameCounters = { created: 0, started: 0, finished: 0, moves: 0, deadlines: 0 };

  constructor({
    registry,
    store = new MemoryStore(),
    now = () => new Date(),
    logger = defaultLogger(),
    deadlineCheckMs = 5_000,
  }: GameManagerOptions) {
    this.#registry = registry;
    this.#now = now;
    this.#log = logger;
    this.#events.setMaxListeners(0);
    this.#store = store;
    this.#deadlineCheckMs = deadlineCheckMs;
  }

  /**
   * Prepare the store, then look in it for deadlines, now and every `deadlineCheckMs` until `close()`. The
   * saved deadlines are the source of truth; this finds the ones this process has no timer for: set before
   * it started, or by another server. Call once at startup, before anything else. Resolves after the first look.
   */
  async init(): Promise<void> {
    await this.#store.init();
    await this.#checkDeadlines();
    const checkLater = () => {
      if (this.#closed) return;
      this.#watcher = setTimeout(() => {
        this.#checkDeadlines()
          .catch((err: unknown) => this.#log.error({ err }, 'checking deadlines failed'))
          .finally(checkLater);
      }, this.#deadlineCheckMs);
      this.#watcher.unref();
    };
    checkLater();
  }

  /** Stop watching deadlines and cancel all timers (e.g. on shutdown). */
  close(): void {
    this.#closed = true;
    clearTimeout(this.#watcher);
    for (const { timeout } of this.#timers.values()) clearTimeout(timeout);
    this.#timers.clear();
  }

  get registry(): GameRegistry {
    return this.#registry;
  }

  /** Running totals since startup (a copy). */
  get counters(): GameCounters {
    return { ...this.#counters };
  }

  /**
   * Subscribe to changes of one game. Returns an unsubscribe function. Called once per saved change, but
   * concurrent changes may be reported out of order, so `get()` the game rather than assuming that the
   * version is the latest.
   */
  onChange(gameId: string, listener: (version: number) => void): () => void {
    const event = `change:${gameId}`;
    this.#events.on(event, listener);
    return () => this.#events.off(event, listener);
  }

  async create(type: string, config?: unknown): Promise<GameView> {
    const definition = this.#registry.get(type);
    if (!definition) throw new GameError(ErrorCode.INVALID_REQUEST, `Unknown game type "${type}"`);

    const parsed = definition.parseConfig(config);
    if (!parsed.ok) throw new GameError(ErrorCode.INVALID_REQUEST, `Invalid config: ${parsed.error}`);
    const parsedConfig = parsed.value;
    assertJson(parsedConfig, `$config(${type}.parseConfig)`);

    const timestamp = this.#now().toISOString();
    const record: LobbyRecord = {
      id: randomUUID(),
      type,
      status: 'lobby',
      version: 0,
      config: parsedConfig,
      seed: randomBytes(16).toString('hex'),
      players: [],
      outcome: null,
      deadline: null,
      moves: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.#store.create(record);
    this.#counters.created += 1;
    this.#log.debug({ gameId: record.id, type }, 'game created');
    return this.#toView(definition, record, null);
  }

  /** Join a game in its lobby. Returns the player's key — the only time it is ever revealed. */
  async join(gameId: string, name: unknown): Promise<JoinResponse> {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > MAX_NAME_LENGTH) {
      throw new GameError(
        ErrorCode.INVALID_REQUEST,
        `Name must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`,
      );
    }
    const { record, definition, result } = await this.#update(gameId, (record, definition) => {
      if (record.status !== 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has already started');
      if (record.players.length >= definition.maxPlayers) throw new GameError(ErrorCode.CONFLICT, 'Game is full');

      // A retry issues a new key. Only the last one is saved, and that's the one returned.
      const { key, keyHash } = issueKey();
      const player: PlayerRecord = { id: `p${record.players.length + 1}`, name: name.trim(), keyHash };
      const joined: LobbyRecord = { ...record, players: [...record.players, player] };
      const next = joined.players.length === definition.maxPlayers ? this.#start(definition, joined) : joined;
      return { next, result: { playerId: player.id, key } };
    });
    this.#log.debug({ gameId, player: result.playerId }, 'player joined');
    if (record.status !== 'lobby') this.#logStarted(record);
    return { ...result, game: this.#toView(definition, record, result.playerId) };
  }

  /** Start a game early (once minPlayers have joined). Any joined player may start it. */
  async start(gameId: string, key: string | undefined): Promise<GameView> {
    const { record, definition, result } = await this.#update(gameId, (record, definition) => {
      const player = this.#authenticate(record, key);
      if (record.status !== 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has already started');
      if (record.players.length < definition.minPlayers) {
        throw new GameError(ErrorCode.CONFLICT, `Need at least ${definition.minPlayers} players to start`);
      }
      return { next: this.#start(definition, record), result: { playerId: player.id } };
    });
    this.#logStarted(record);
    return this.#toView(definition, record, result.playerId);
  }

  /**
   * `expectedPhase` is the `phase` of the view the move was chosen from. If the game has moved on since, the
   * move is rejected with CONFLICT.
   */
  async move(gameId: string, key: string | undefined, move: unknown, expectedPhase: number): Promise<GameView> {
    const { record, definition, result } = await this.#update(gameId, (record, definition) => {
      const player = this.#authenticate(record, key);
      if (record.status === 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has not started');
      if (record.status === 'finished') throw new GameError(ErrorCode.CONFLICT, 'Game is finished');

      // The deadline has passed but nothing has acted on it yet. Do that now, and refuse the move: nobody has
      // seen the state after it, so the move was meant for the one before.
      const expired = this.#expire(definition, record);
      if (expired) return { next: expired, result: { playerId: player.id, late: true, parsedMove: null } };

      // The same, when the game had already moved on: a deadline fired, or other players' moves ended the round.
      if (expectedPhase !== phaseOf(definition, record)) {
        throw new GameError(ErrorCode.CONFLICT, 'The game has moved on since this move was chosen');
      }

      const { state } = record; // narrowed to a started record by the status checks above
      // The game decides whether this player may make this move now, turn included.
      const parsed = definition.parseMove(move, state, player.id);
      if (!parsed.ok) throw moveError(parsed);
      const parsedMove = parsed.value;
      assertJson(parsedMove, `$move(${record.type}.parseMove)`);

      const applied = definition.applyMove(state, parsedMove, player.id, { now: this.#now().getTime() });
      if (!applied.ok) throw moveError(applied);

      // Save what the game understood, not what was sent: the client may have put anything else in the request.
      const entry = { kind: 'move', player: player.id, move: parsedMove } as const;
      const next = this.#transition(definition, record, applied.value, entry);
      return { next, result: { playerId: player.id, late: false, parsedMove } };
    });

    if (result.late) {
      this.#countDeadline(record);
      throw new GameError(ErrorCode.CONFLICT, 'The deadline for this move has passed');
    }

    this.#counters.moves += 1;
    // At debug only, so a hidden move isn't in the default logs while the game is still on. It's what the
    // game's `parseMove` returned, never the raw request body.
    const { playerId, parsedMove } = result;
    this.#log.debug({ gameId, player: playerId, version: record.version, move: parsedMove }, 'move');
    if (record.status === 'finished') this.#logFinished(record);
    return this.#toView(definition, record, playerId);
  }

  /** The record after a move or deadline: validate the game's new state, add to the move log, update the outcome. */
  #transition(
    definition: AnyGameDefinition,
    record: StartedRecord,
    state: unknown,
    entry: Pick<MoveRecord, 'kind' | 'player' | 'move'>,
  ): StartedRecord {
    assertJson(state, `$state(${record.type}.${entry.kind === 'move' ? 'applyMove' : 'onDeadline'})`);
    const outcome = definition.outcome(state);
    const logged: MoveRecord = { ...entry, version: record.version + 1, at: this.#now().toISOString() };
    return {
      ...record,
      state,
      outcome,
      status: outcome ? 'finished' : 'active',
      moves: [...record.moves, logged].slice(-MAX_LOGGED_MOVES),
    };
  }

  #logStarted(record: GameRecord): void {
    this.#counters.started += 1;
    this.#log.info({ gameId: record.id, type: record.type, players: record.players.length }, 'game started');
    if (record.status === 'finished') this.#logFinished(record); // a game can be over at setup
  }

  #logFinished(record: GameRecord): void {
    this.#counters.finished += 1;
    this.#log.info(
      {
        gameId: record.id,
        type: record.type,
        outcome: record.outcome,
        moves: record.moves.length, // stops at MAX_LOGGED_MOVES
        durationMs: Date.parse(record.updatedAt) - Date.parse(record.createdAt),
      },
      'game finished',
    );
  }

  /** Arm timers for the saved deadlines that fall before the next check. */
  async #checkDeadlines(): Promise<void> {
    const now = this.#now().getTime();
    // Look two checks ahead, so that a slow check doesn't make a deadline late.
    const due = await this.#store.dueBy(now + 2 * this.#deadlineCheckMs);

    // Forget failures that were resolved elsewhere, such as by another server.
    const ids = new Set(due.map(({ id }) => id));
    for (const id of this.#deadlineFailures.keys()) if (!ids.has(id)) this.#deadlineFailures.delete(id);

    for (const game of due) {
      const failure = this.#deadlineFailures.get(game.id);
      if (!failure || failure.retryAt <= now) this.#schedule(game);
    }
  }

  /**
   * (Re)arm the timer for a game's saved deadline, if it has one. Concurrent changes can get here out of
   * order, so a deadline older than the one the timer was armed from is ignored.
   *
   * No version is kept for a game without a timer, so a late, older deadline may arm one that is no longer
   * needed. That's harmless: `#fireDeadline` checks the saved game before it acts.
   */
  #schedule({ id, version, deadline }: Omit<GameDeadline, 'deadline'> & { deadline: number | null }): void {
    if (this.#closed) return;
    const armed = this.#timers.get(id);
    if (armed) {
      if (armed.version > version) return;
      clearTimeout(armed.timeout);
      this.#timers.delete(id);
    }
    if (deadline === null) return;

    const delay = Math.min(Math.max(0, deadline - this.#now().getTime()), MAX_TIMER_MS);
    const timeout = setTimeout(() => {
      this.#timers.delete(id);
      this.#fireDeadline(id).catch((err: unknown) => {
        // The deadline is still saved, so the next check will find it again. Wait longer after each failure.
        const count = (this.#deadlineFailures.get(id)?.count ?? 0) + 1;
        const wait = Math.min(this.#deadlineCheckMs * 2 ** count, MAX_RETRY_MS);
        this.#deadlineFailures.set(id, { count, retryAt: this.#now().getTime() + wait });
        this.#log.error({ err, gameId: id }, 'deadline handler failed');
      });
    }, delay);
    timeout.unref();
    this.#timers.set(id, { version, timeout });
  }

  /** Act on a game's deadline, unless it was already dealt with or has moved. Safe to call at any time. */
  async #fireDeadline(gameId: string): Promise<void> {
    const { record, result: fired } = await this.#update(gameId, (record, definition) => {
      const next = record.status === 'active' ? this.#expire(definition, record) : null;
      return { next, result: next !== null }; // if it isn't due yet, `#update` re-arms the timer for it
    });
    if (fired) this.#countDeadline(record);
  }

  /** The record after its deadline, or null if that hasn't passed. Runs inside updates: no side effects. */
  #expire(definition: AnyGameDefinition, record: StartedRecord): StartedRecord | null {
    const at = record.deadline;
    const now = this.#now().getTime();
    if (at === null || at > now) return null;
    // The game had deadlines when this one was saved, but no longer does. Saving it again clears the deadline.
    if (!definition.onDeadline) return { ...record };

    const state = definition.onDeadline(record.state, { now });
    const next = this.#transition(definition, record, state, { kind: 'deadline', player: null, move: null });
    // Guard against a game bug that would otherwise re-fire this timer in a tight loop.
    const nextAt = deadlineOf(definition, next);
    if (nextAt !== null && nextAt <= at) {
      throw new Error(
        `${record.type}.onDeadline did not move the deadline forward (game ${record.id}); state left unchanged`,
      );
    }
    return next;
  }

  #countDeadline(record: GameRecord): void {
    this.#counters.deadlines += 1;
    this.#log.debug({ gameId: record.id, player: null, version: record.version }, 'deadline fired');
    if (record.status === 'finished') this.#logFinished(record);
  }

  /**
   * Get a game as seen by the holder of `key`, or as a spectator if no key is given.
   * A key that doesn't belong to this game is rejected rather than silently downgraded.
   */
  async get(gameId: string, key?: string): Promise<GameView> {
    const { record, definition } = await this.#load(gameId);
    const viewer = key === undefined ? null : this.#authenticate(record, key).id;
    return this.#toView(definition, record, viewer);
  }

  // -------------------------------------------------------------------------

  /** Run setup and turn a lobby record into a started one. */
  #start(definition: AnyGameDefinition, record: LobbyRecord): StartedRecord {
    const state = definition.setup({
      players: record.players.map((p) => p.id),
      config: record.config,
      seed: record.seed as Seed,
      now: this.#now().getTime(),
    });
    assertJson(state, `$state(${record.type}.setup)`);
    const outcome = definition.outcome(state);
    return { ...record, status: outcome ? 'finished' : 'active', state, outcome };
  }

  #authenticate(record: GameRecord, key: string | undefined): PlayerRecord {
    const player = findPlayerByKey(record.players, key);
    if (!player) throw new GameError(ErrorCode.UNAUTHORIZED, 'Missing or invalid player key for this game');
    return player;
  }

  /** The game as this viewer may see it. Everything sent to clients about a game comes from here. */
  #toView(definition: AnyGameDefinition, record: GameRecord, viewer: PlayerId | null): GameView {
    const view = this.#buildView(definition, record, viewer);
    // The default `view` shows the whole state, so a game that keeps the seed there and forgets `view` would leak it.
    if (JSON.stringify(view).includes(record.seed)) {
      throw new Error(`${record.type} would show its seed, which gives away every roll and card: leave it out of view`);
    }
    return view;
  }

  #buildView(definition: AnyGameDefinition, record: GameRecord, viewer: PlayerId | null): GameView {
    const base = {
      id: record.id,
      type: record.type,
      config: record.config,
      version: record.version,
      players: record.players.map(({ id, name }) => ({ id, name })),
      outcome: record.outcome,
      you: viewer,
    };
    if (record.status === 'lobby') return { ...base, status: 'lobby', activePlayers: [], deadline: null };

    const { state } = record;
    return {
      ...base,
      status: record.status,
      activePlayers: record.status === 'active' ? definition.activePlayers(state) : [],
      deadline: record.deadline,
      now: this.#now().getTime(),
      phase: phaseOf(definition, record),
      state: definition.view ? definition.view(state, viewer) : state,
      ...(viewer === null ? {} : this.#legalMoves(definition, record, viewer)),
    };
  }

  /**
   * What a player can do now, for their own view only. The game can be played without the list, so if the game fails
   * to make one, log it and leave it out: the move that led here may be saved already.
   */
  #legalMoves(definition: AnyGameDefinition, record: StartedRecord, player: PlayerId): { legalMoves?: Json[] } {
    if (!definition.legalMoves) return {};
    if (record.status !== 'active') return { legalMoves: [] };
    try {
      const moves: unknown = definition.legalMoves(record.state, player);
      if (!Array.isArray(moves)) throw new TypeError(`${record.type}.legalMoves did not return an array`);
      assertJson(moves, `$legalMoves(${record.type}.legalMoves)`);
      return { legalMoves: moves as Json[] };
    } catch (err) {
      this.#log.error({ err, gameId: record.id, player }, 'legalMoves failed');
      return {};
    }
  }

  async #load(gameId: string): Promise<Loaded> {
    const record = await this.#store.get(gameId);
    if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
    return { record, definition: this.#definitionOf(record) };
  }

  /**
   * The only way to change a game. `compute` gets the saved record and returns the next one, or `null` to
   * leave it as it is. The version, `deadline` and `updatedAt` are set here. Returns the record as it is afterwards.
   *
   * The store may run `compute` more than once, so it must have no side effects: no logging, counting,
   * timers or events. Do those after this resolves, when the change is saved and has happened exactly once.
   */
  async #update<T>(
    gameId: string,
    compute: (record: GameRecord, definition: AnyGameDefinition) => GameUpdate<T>,
  ): Promise<Loaded & { result: T }> {
    const { changed, ...updated } = await this.#store.update(gameId, (record) => {
      const definition = this.#definitionOf(record);
      const version = record.version + 1;
      const { next, result } = compute(record, definition);
      if (!next) return { next, result: { record, definition, result, changed: false } };
      const deadline = deadlineOf(definition, next);
      const saved: GameRecord = { ...next, version, deadline, updatedAt: this.#now().toISOString() };
      if (saved.status !== 'lobby') phaseOf(definition, saved); // throws, saving nothing, if the game's is invalid
      assertCanGoOn(definition, saved);
      return { next: saved, result: { record: saved, definition, result, changed: true } };
    });
    this.#deadlineFailures.delete(gameId);
    this.#schedule(updated.record);
    if (changed) this.#events.emit(`change:${gameId}`, updated.record.version);
    return updated;
  }

  #definitionOf(record: GameRecord): AnyGameDefinition {
    const definition = this.#registry.get(record.type);
    if (!definition) throw new GameError(ErrorCode.INTERNAL, `Game type "${record.type}" is no longer registered`);
    return definition;
  }
}

/** Why a game refused a move. The game's `code` isn't trusted: any other would become the wrong HTTP status. */
function moveError({ code, error }: Failure): GameError {
  return new GameError(code === ErrorCode.NOT_YOUR_TURN ? code : ErrorCode.INVALID_MOVE, error);
}

/** What a move must be made for to count now: see `GameDefinition.phase`. */
function phaseOf(definition: AnyGameDefinition, record: StartedRecord): number {
  if (!definition.phase) return record.version;
  const phase = definition.phase(record.state);
  if (!Number.isInteger(phase)) throw new TypeError(`${record.type}.phase returned ${phase}, which is not an integer`);
  return phase;
}

/**
 * Throws if a game isn't over but is waiting for nobody. That's a bug in the game, even if it has a deadline.
 * It can't tell whether the players it's waiting for have a legal move.
 */
function assertCanGoOn(definition: AnyGameDefinition, record: GameRecord): void {
  if (record.status !== 'active') return;
  const ids = new Set(record.players.map(({ id }) => id));
  if (definition.activePlayers(record.state).some((id) => ids.has(id))) return;
  throw new Error(
    `${record.type} isn't over, but activePlayers names no player in the game (game ${record.id}); nothing was saved`,
  );
}

/** When the game's time runs out, if it has a limit. Throws if the game returns anything but a time or null. */
function deadlineOf(definition: AnyGameDefinition, record: GameRecord): number | null {
  if (record.status !== 'active' || !definition.deadline) return null;
  const deadline: unknown = definition.deadline(record.state);
  if (deadline !== null && !Number.isFinite(deadline)) {
    throw new TypeError(`${record.type}.deadline returned ${String(deadline)}, which is not a finite number or null`);
  }
  return deadline as number | null;
}
