import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ErrorCode, type GameView, type Json, type JoinResponse, type PlayerId } from '@gs/sdk';
import { findPlayerByKey, issueKey } from './auth.ts';
import { GameError } from './errors.ts';
import { assertJson } from './json.ts';
import { GameLocks, type GameTransaction } from './locks.ts';
import { defaultLogger, type Logger } from '../log.ts';
import type { GameRecord, LobbyRecord, MoveRecord, PlayerRecord, StartedRecord } from './record.ts';
import type { AnyGameDefinition, GameRegistry } from './registry.ts';
import { MemoryStore, type GameStore } from './store.ts';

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
type CommitOptions = { bumpVersion?: boolean };
type Transaction = GameTransaction<Loaded, GameRecord, CommitOptions>;

const MAX_NAME_LENGTH = 40;
/** setTimeout's ceiling (~24.8 days). Longer deadlines are re-checked when this fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Transport-agnostic game orchestration: lifecycle, auth, turn enforcement,
 * serialization, and change notification. Knows nothing about any specific game.
 */
export class GameManager {
  readonly #registry: GameRegistry;
  readonly #now: () => Date;
  readonly #events = new EventEmitter();
  readonly #locks: GameLocks<Loaded, GameRecord, CommitOptions>;
  readonly #timers = new Map<string, NodeJS.Timeout>();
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
    // The store is only captured by these closures, never kept on the manager, so every read and
    // write of a game goes through its lock: `#locks.read` to look, `#withLock` to change it.
    this.#locks = new GameLocks<Loaded, GameRecord, CommitOptions>({
      ids: async () => (await store.list()).map((record) => record.id),
      load: async (gameId) => {
        const record = await store.get(gameId);
        if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
        const definition = this.#registry.get(record.type);
        if (!definition) throw new GameError(ErrorCode.INTERNAL, `Game type "${record.type}" is no longer registered`);
        return { record, definition };
      },
      commit: async (record, { bumpVersion = true } = {}) => {
        // A record comes from tx.load() in the same transaction, or from create(), so its type is registered.
        const definition = this.#registry.get(record.type);
        if (!definition) throw new GameError(ErrorCode.INTERNAL, `Game type "${record.type}" is no longer registered`);
        if (bumpVersion) record.version += 1;
        record.updatedAt = this.#now().toISOString();
        await store.put(record);
        this.#schedule(definition, record);
        this.#events.emit(`change:${record.id}`, record.version);
      },
    });
  }

  /**
   * Re-arm deadline timers for every active game in the store. Call once at startup when
   * using a store that already holds games (e.g. restored from a snapshot).
   */
  async restoreTimers(): Promise<void> {
    for (const gameId of await this.#locks.ids()) {
      try {
        await this.#locks.read(gameId, async (reader) => {
          const { record, definition } = await reader.load();
          this.#schedule(definition, record);
        });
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
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  get registry(): GameRegistry {
    return this.#registry;
  }

  /** Running totals since startup (a copy). */
  get counters(): GameCounters {
    return { ...this.#counters };
  }

  /** Subscribe to changes of one game. Returns an unsubscribe function. */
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
    // A new game is committed like any other. There's nothing to load: the id is brand new.
    await this.#withLock(record.id, (tx) => tx.commit(record, { bumpVersion: false }));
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
    return this.#withLock(gameId, async (tx) => {
      const { record, definition } = await tx.load();
      if (record.status !== 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has already started');
      if (record.players.length >= definition.maxPlayers) throw new GameError(ErrorCode.CONFLICT, 'Game is full');

      const { key, keyHash } = issueKey();
      const player: PlayerRecord = { id: `p${record.players.length + 1}`, name: name.trim(), keyHash };
      record.players.push(player);
      const next = record.players.length === definition.maxPlayers ? this.#start(definition, record) : record;

      await tx.commit(next);
      this.#log.debug({ gameId, player: player.id }, 'player joined');
      if (next.status !== 'lobby') this.#logStarted(next);
      return { playerId: player.id, key, game: this.#toView(definition, next, player.id) };
    });
  }

  /** Start a game early (once minPlayers have joined). Any joined player may start it. */
  async start(gameId: string, key: string | undefined): Promise<GameView> {
    return this.#withLock(gameId, async (tx) => {
      const { record, definition } = await tx.load();
      const player = this.#authenticate(record, key);
      if (record.status !== 'lobby') throw new GameError(ErrorCode.CONFLICT, 'Game has already started');
      if (record.players.length < definition.minPlayers) {
        throw new GameError(ErrorCode.CONFLICT, `Need at least ${definition.minPlayers} players to start`);
      }
      const started = this.#start(definition, record);
      await tx.commit(started);
      this.#logStarted(started);
      return this.#toView(definition, started, player.id);
    });
  }

  async move(gameId: string, key: string | undefined, move: unknown, options: MoveOptions = {}): Promise<GameView> {
    return this.#withLock(gameId, async (tx) => {
      const { record, definition } = await tx.load();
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

      const result = definition.applyMove(state, parsed.value, player.id, { now: this.#now().getTime() });
      if (!result.ok) throw new GameError(ErrorCode.INVALID_MOVE, result.error);

      const entry = { kind: 'move', player: player.id, move: moveJson } as const;
      await this.#transition(tx, definition, record, result.value, entry, parsed.value);
      return this.#toView(definition, record, player.id);
    });
  }

  /**
   * Apply a new game state: validate, log, update outcome, persist, notify. `parsedMove` is what the
   * game's `parseMove` returned; it's what gets logged, never the raw request body.
   */
  async #transition(
    tx: Transaction,
    definition: AnyGameDefinition,
    record: StartedRecord,
    next: unknown,
    entry: Pick<MoveRecord, 'kind' | 'player' | 'move'>,
    parsedMove?: unknown,
  ): Promise<void> {
    assertJson(next, `$state(${record.type}.${entry.kind === 'move' ? 'applyMove' : 'onDeadline'})`);
    record.state = next;
    record.version += 1;
    record.moves.push({ ...entry, version: record.version, at: this.#now().toISOString() });
    record.outcome = definition.outcome(next);
    if (record.outcome) record.status = 'finished';
    await tx.commit(record, { bumpVersion: false });

    // At debug only, so a hidden move isn't in the default logs while the game is still on.
    const fields = { gameId: record.id, player: entry.player, version: record.version };
    if (entry.kind === 'move') {
      this.#counters.moves += 1;
      this.#log.debug({ ...fields, move: parsedMove }, 'move');
    } else {
      this.#counters.deadlines += 1;
      this.#log.debug(fields, 'deadline fired');
    }
    if (record.status === 'finished') this.#logFinished(record);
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

  /** (Re)arm the timer for a game's current deadline, if it has one. */
  #schedule(definition: AnyGameDefinition, record: GameRecord): void {
    clearTimeout(this.#timers.get(record.id));
    this.#timers.delete(record.id);
    if (record.status !== 'active' || !definition.deadline) return;
    const at = definition.deadline(record.state);
    if (at === null) return;

    const delay = Math.min(Math.max(0, at - this.#now().getTime()), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      this.#timers.delete(record.id);
      this.#fireDeadline(record.id).catch((err: unknown) =>
        this.#log.error({ err, gameId: record.id }, 'deadline handler failed'),
      );
    }, delay);
    timer.unref();
    this.#timers.set(record.id, timer);
  }

  async #fireDeadline(gameId: string): Promise<void> {
    await this.#withLock(gameId, async (tx) => {
      const { record, definition } = await tx.load();
      if (record.status !== 'active' || !definition.deadline || !definition.onDeadline) return;

      // State may have changed since the timer was armed; only act if the deadline really has passed.
      const at = definition.deadline(record.state);
      const now = this.#now().getTime();
      if (at === null) return;
      if (at > now) return this.#schedule(definition, record);

      const next = definition.onDeadline(record.state, { now });
      // Guard against a game bug that would otherwise re-fire this timer in a tight loop.
      assertJson(next, `$state(${record.type}.onDeadline)`);
      const nextAt = definition.outcome(next) ? null : definition.deadline(next);
      if (nextAt !== null && nextAt <= at) {
        throw new Error(
          `${record.type}.onDeadline did not move the deadline forward (game ${gameId}); state left unchanged`,
        );
      }
      await this.#transition(tx, definition, record, next, { kind: 'deadline', player: null, move: null });
    });
  }

  /**
   * Get a game as seen by the holder of `key`, or as a spectator if no key is given.
   * A key that doesn't belong to this game is rejected rather than silently downgraded.
   */
  async get(gameId: string, key?: string): Promise<GameView> {
    // A read lock: waits for any write in progress on this game, so it never sees a half-done one.
    return this.#locks.read(gameId, async (reader) => {
      const { record, definition } = await reader.load();
      const viewer = key === undefined ? null : this.#authenticate(record, key).id;
      return this.#toView(definition, record, viewer);
    });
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

  /**
   * Take the game's write lock: `fn` runs alone, after every earlier read and write on the game.
   * It gets the only handle that can commit a record of this game, which stops working once `fn` settles.
   * Never call `get()` on the same game from inside `fn`: it would wait for `fn` to finish.
   */
  #withLock<T>(gameId: string, fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.#locks.write(gameId, fn);
  }
}
