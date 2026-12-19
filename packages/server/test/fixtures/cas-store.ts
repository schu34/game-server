import { ErrorCode } from '@gs/sdk';
import { assertValidUpdate, GameError, type GameRecord, type GameStore, type GameUpdate } from '../../src/index.ts';

/**
 * A store that works like a database with compare-and-set: it loads, runs `fn`, and saves only if the
 * version hasn't changed, else it starts again. `conflicts` makes every update lose that many times first,
 * so `fn` always runs at least `conflicts + 1` times.
 */
export class CasStore implements GameStore {
  readonly #data = new Map<string, string>();
  readonly #conflicts: number;
  /** How many times any `fn` has run. */
  attempts = 0;

  constructor({ conflicts = 0 }: { conflicts?: number } = {}) {
    this.#conflicts = conflicts;
  }

  async get(id: string): Promise<GameRecord | undefined> {
    await null; // a round trip: other operations may run here
    return this.#read(id);
  }

  async create(record: GameRecord): Promise<void> {
    await null;
    if (this.#data.has(record.id)) throw new Error(`Game ${record.id} already exists`);
    this.#data.set(record.id, JSON.stringify(record));
  }

  async update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const record = await this.get(id);
      if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
      const { version } = record;

      this.attempts += 1;
      const { next, result } = fn(record);
      if (next) assertValidUpdate(id, version, next);

      await null;
      if (attempt < this.#conflicts || this.#read(id)?.version !== version) continue;
      if (next) this.#data.set(id, JSON.stringify(next));
      return result;
    }
  }

  async ids(): Promise<string[]> {
    return [...this.#data.keys()];
  }

  async put(record: GameRecord): Promise<void> {
    this.#data.set(record.id, JSON.stringify(record));
  }

  #read(id: string): GameRecord | undefined {
    const raw = this.#data.get(id);
    return raw === undefined ? undefined : (JSON.parse(raw) as GameRecord);
  }
}
