import { ErrorCode } from '@gs/sdk';
import { GameError } from '#src/core/errors.ts';
import type { GameRecord } from '#src/core/record.ts';

/** What an update decided: the record to save (`null` to leave the game as it is) and what to return. */
export type GameUpdate<T> = { next: GameRecord | null; result: T };

/** A saved deadline, and the version of the game it belongs to. */
export type GameDeadline = { id: string; version: number; deadline: number };

/**
 * Persistence boundary. Each implementation provides its own concurrency control, in whatever way suits
 * it: a synchronous critical section in memory, a row lock, or compare-and-set with retries.
 * Run `test/fixtures/store-contract.ts` against every implementation.
 */
export interface GameStore {
  /**
   * Prepare the store for use, such as by creating tables. `GameManager.init` calls it at startup, before
   * anything else. It must keep existing games, and be safe to run again or by several servers at once.
   */
  init(): Promise<void>;

  /** The latest saved record, as a copy the caller may keep. */
  get(id: string): Promise<GameRecord | undefined>;

  /** Save a new game. Rejects, changing nothing, if the id is already taken. */
  create(record: GameRecord): Promise<void>;

  /**
   * Atomically load a game, compute its next record and save it. No other update is lost or seen half-done.
   *
   * - `fn` can't change the record it's given (the types are read-only); it returns a new one.
   * - `fn` is synchronous and may run more than once (a compare-and-set store retries it), so it must
   *   have no side effects. Only the last run's record is saved, and only its result is returned.
   * - `next: null` saves nothing. If `fn` throws, the update rejects with that error and saves nothing.
   * - `next` must keep the game's id and increase `version`, which a store may use as its compare-and-set
   *   token. Anything else is a bug: the update rejects and saves nothing.
   * - Rejects with a NOT_FOUND `GameError`, without running `fn`, if there is no such game.
   */
  update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T>;

  /**
   * The games whose saved `deadline` is at or before `time` (epoch ms), overdue ones included, earliest
   * first. Servers call this every few seconds, so it must not read every game.
   */
  dueBy(time: number): Promise<GameDeadline[]>;
}

/**
 * In-memory store that keeps records as JSON strings. Round-tripping through JSON on
 * every read/write enforces serializability by construction and guarantees callers
 * never share mutable references with the stored copy.
 */
export class MemoryStore implements GameStore {
  readonly #data = new Map<string, string>();
  /** The games that have a deadline, so that `dueBy` needn't parse every record. */
  readonly #deadlines = new Map<string, GameDeadline>();

  async init(): Promise<void> {} // nothing to prepare

  async get(id: string): Promise<GameRecord | undefined> {
    const raw = this.#data.get(id);
    return raw === undefined ? undefined : (JSON.parse(raw) as GameRecord);
  }

  async create(record: GameRecord): Promise<void> {
    if (this.#data.has(record.id)) throw new Error(`Game ${record.id} already exists`);
    this.#save(record);
  }

  // Atomic because nothing here awaits: no other code can run between the load and the save.
  async update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T> {
    const raw = this.#data.get(id);
    if (raw === undefined) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
    const record = JSON.parse(raw) as GameRecord;
    const { next, result } = fn(record);
    if (next) {
      assertValidUpdate(id, record.version, next);
      this.#save(next);
    }
    return result;
  }

  async dueBy(time: number): Promise<GameDeadline[]> {
    return [...this.#deadlines.values()]
      .filter(({ deadline }) => deadline <= time)
      .sort((a, b) => a.deadline - b.deadline)
      .map((due) => ({ ...due }));
  }

  #save(record: GameRecord): void {
    const { id, version, deadline } = record;
    this.#data.set(id, JSON.stringify(record));
    if (deadline === null) this.#deadlines.delete(id);
    else this.#deadlines.set(id, { id, version, deadline });
  }

  /** Dump all records, e.g. to save a snapshot before shutdown. */
  snapshot(): string {
    return JSON.stringify([...this.#data.values()].map((raw) => JSON.parse(raw)));
  }

  /** Restore from `snapshot()` output. */
  static fromSnapshot(snapshot: string): MemoryStore {
    const store = new MemoryStore();
    for (const record of JSON.parse(snapshot) as GameRecord[]) {
      store.#save(record);
    }
    return store;
  }
}

/** For stores: check the record an update wants to save. Failing is a programming bug, so it's a plain Error. */
export function assertValidUpdate(id: string, version: number, next: GameRecord): void {
  if (next.id !== id) throw new Error(`Update of game ${id} cannot save game ${next.id}`);
  if (next.version <= version) {
    throw new Error(`Update of game ${id} must increase its version (${version} → ${next.version})`);
  }
}
