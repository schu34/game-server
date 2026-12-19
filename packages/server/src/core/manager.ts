import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ErrorCode, type GameView, type Json, type JoinResponse, type PlayerId } from '@gs/sdk';
import { findPlayerByKey, issueKey } from './auth.ts';
import { GameError } from './errors.ts';
import { assertJson } from './json.ts';
import { defaultLogger, type Logger } from '../log.ts';
import type { GameRecord, LobbyRecord, MoveRecord, PlayerRecord, StartedRecord } from './record.ts';
import type { AnyGameDefinition, GameRegistry } from './registry.ts';
import { MemoryStore, type GameStore, type GameUpdate } from './store.ts';

export type GameManagerOptions = {
  registry: GameRegistry;
  store?: GameStore;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** Where game events and background errors (deadline timers) go. Default: JSON on stdout at LOG_LEVEL. */
  logger?: Logger;
};

/** Running totals since the manager was created, for monitoring. */
export type GameCounters = { created: number; started: number; finished: number; moves: number; deadlines: number };

export type MoveOptions = {
  /** Reject with CONFLICT unless the game is at exactly this version. Don't use for simultaneous-move games. */
  expectedVersion?: number;
};

type Loaded = { record: GameRecord; definition: AnyGameDefinition };

/** A deadline timer, and the version of the record it was armed from. */
type ArmedTimer = { version: number; timeout: NodeJS.Timeout };

const MAX_NAME_LENGTH = 40;
/** setTimeout's ceiling (~24.8 days). Longer deadlines are re-checked when this fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Transport-agnostic game orchestration: lifecycle, auth, turn enforcement,
 * deadline timers, and change notification. Knows nothing about any specific game.
 */
export class GameManager {
  readonly #registry: GameRegistry;
  readonly #now: () => Date;
  readonly #events = new EventEmitter();
  readonly #store: GameStore;
  readonly #timers = new Map<string, ArmedTimer>();
  readonly #log: Logger;
  readonly #counters: GameCounters = { created: 0, started: 0, finished: 0, moves: 0, deadlines: 0 };

  constructor({
    registry,
    store = new MemoryStore(),
    now = () => new Date(),
    logger = defaultLogger(),
  }: GameManagerOptions) {
    this.#registry = registry;
    this.#now = now;
    this.#log = logger;
    this.#events.setMaxListeners(0);
    this.#store = store;
  }

  /**
   * Re-arm deadline timers for every active game in the store. Call once at startup when
   * using a store that already holds games (e.g. restored from a snapshot).
   */
  async restoreTimers(): Promise<void> {
    for (const gameId of await this.#store.ids()) {
      try {
        const { record, definition } = await this.#load(gameId);
        this.#schedule(definition, record);
      } catch (error) {
        // Skip a game deleted since it was listed, or whose type is no longer registered: one stale
        // record in a snapshot must not stop the server from starting.
        const skippable =
          error instanceof GameError && (error.code === ErrorCode.NOT_FOUND || error.code === ErrorCode.INTERNAL);
        if (!skippable) throw error;
      }
    }
  }

  /** Cancel all pending deadline timers (e.g. on shutdown). */
  close(): void {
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

  async move(gameId: string, key: string | undefined, move: unknown, options: MoveOptions = {}): Promise<GameView> {
    const { record, definition, result } = await this.#update(gameId, (record, definition) => {
      const player = this.#authenticate(record, key);
      if (record.status === 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has not started');
      if (record.status === 'finished') throw new GameError(ErrorCode.CONFLICT, 'Game is finished');
      if (options.expectedVersion !== undefined && options.expectedVersion !== record.version) {
        throw new GameError(
          ErrorCode.CONFLICT,
          `Expected version ${options.expectedVersion} but game is at ${record.version}`,
        );
      }

      const { state } = record; // narrowed to a started record by the status checks above
      if (!definition.activePlayers(state).includes(player.id)) {
        throw new GameError(ErrorCode.NOT_YOUR_TURN, 'It is not your turn');
      }

      let moveJson: Json;
      try {
        assertJson(move, '$move');
        moveJson = move;
      } catch (error) {
        throw new GameError(ErrorCode.INVALID_MOVE, (error as Error).message);
      }

      const parsed = definition.parseMove(moveJson, state, player.id);
      if (!parsed.ok) throw new GameError(ErrorCode.INVALID_MOVE, parsed.error);

      const applied = definition.applyMove(state, parsed.value, player.id, { now: this.#now().getTime() });
      if (!applied.ok) throw new GameError(ErrorCode.INVALID_MOVE, applied.error);

      const entry = { kind: 'move', player: player.id, move: moveJson } as const;
      const next = this.#transition(definition, record, applied.value, entry);
      return { next, result: { playerId: player.id, parsedMove: parsed.value as unknown } };
    });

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
    return {
      ...record,
      state,
      outcome,
      status: outcome ? 'finished' : 'active',
      moves: [...record.moves, { ...entry, version: record.version + 1, at: this.#now().toISOString() }],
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
        moves: record.moves.length,
        durationMs: Date.parse(record.updatedAt) - Date.parse(record.createdAt),
      },
      'game finished',
    );
  }

  /**
   * (Re)arm the timer for a game's current deadline, if it has one. Concurrent changes can get here out of
   * order, so a record older than the one the timer was armed from is ignored.
   *
   * No version is kept for a game without a timer, so a late, older record may arm one that is no longer
   * needed. That's harmless: `#fireDeadline` checks the saved game before it acts.
   */
  #schedule(definition: AnyGameDefinition, record: GameRecord): void {
    const armed = this.#timers.get(record.id);
    if (armed) {
      if (armed.version > record.version) return;
      clearTimeout(armed.timeout);
      this.#timers.delete(record.id);
    }
    if (record.status !== 'active' || !definition.deadline) return;
    const at = definition.deadline(record.state);
    if (at === null) return;

    const delay = Math.min(Math.max(0, at - this.#now().getTime()), MAX_TIMER_MS);
    const timeout = setTimeout(() => {
      this.#timers.delete(record.id);
      this.#fireDeadline(record.id).catch((err: unknown) =>
        this.#log.error({ err, gameId: record.id }, 'deadline handler failed'),
      );
    }, delay);
    timeout.unref();
    this.#timers.set(record.id, { version: record.version, timeout });
  }

  async #fireDeadline(gameId: string): Promise<void> {
    const { record, result: fired } = await this.#update(gameId, (record, definition) => {
      const unchanged = { next: null, result: false };
      if (record.status !== 'active' || !definition.deadline || !definition.onDeadline) return unchanged;

      // State may have changed since the timer was armed; only act if the deadline really has passed.
      // If it hasn't, `#update` re-arms the timer for it.
      const at = definition.deadline(record.state);
      const now = this.#now().getTime();
      if (at === null || at > now) return unchanged;

      const next = definition.onDeadline(record.state, { now });
      // Guard against a game bug that would otherwise re-fire this timer in a tight loop.
      assertJson(next, `$state(${record.type}.onDeadline)`);
      const nextAt = definition.outcome(next) ? null : definition.deadline(next);
      if (nextAt !== null && nextAt <= at) {
        throw new Error(
          `${record.type}.onDeadline did not move the deadline forward (game ${gameId}); state left unchanged`,
        );
      }
      const entry = { kind: 'deadline', player: null, move: null } as const;
      return { next: this.#transition(definition, record, next, entry), result: true };
    });
    if (!fired) return;

    this.#counters.deadlines += 1;
    this.#log.debug({ gameId, player: null, version: record.version }, 'deadline fired');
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
      seed: record.seed,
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

  #toView(definition: AnyGameDefinition, record: GameRecord, viewer: PlayerId | null): GameView {
    const base = {
      id: record.id,
      type: record.type,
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
      deadline: record.status === 'active' && definition.deadline ? definition.deadline(state) : null,
      state: definition.view ? definition.view(state, viewer) : state,
    };
  }

  async #load(gameId: string): Promise<Loaded> {
    const record = await this.#store.get(gameId);
    if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
    return { record, definition: this.#definitionOf(record) };
  }

  /**
   * The only way to change a game. `compute` gets the saved record and returns the next one, or `null` to
   * leave it as it is. The version and `updatedAt` are set here. Returns the record as it is afterwards.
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
      const saved: GameRecord = { ...next, version, updatedAt: this.#now().toISOString() };
      return { next: saved, result: { record: saved, definition, result, changed: true } };
    });
    this.#schedule(updated.definition, updated.record);
    if (changed) this.#events.emit(`change:${gameId}`, updated.record.version);
    return updated;
  }

  #definitionOf(record: GameRecord): AnyGameDefinition {
    const definition = this.#registry.get(record.type);
    if (!definition) throw new GameError(ErrorCode.INTERNAL, `Game type "${record.type}" is no longer registered`);
    return definition;
  }
}
