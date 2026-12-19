import { ErrorCode } from '@gs/sdk';
import {
  assertValidUpdate,
  GameError,
  type GameRecord,
  type GameStore,
  type GameUpdate,
  type Logger,
} from '@gs/server';
import { Pool, type PoolConfig } from 'pg';

export type PostgresStoreOptions = {
  /** Connection settings, usually just `connectionString`. Passed to `pg`'s `Pool`. */
  pool: PoolConfig;
  /** Told when an idle connection breaks (e.g. the database restarted). The pool replaces it by itself. */
  logger: Logger;
};

/**
 * `record` is the whole game. `version` and `status` are copies of its fields, for queries to use.
 *
 * It's `json`, not `jsonb`, because `jsonb` rejects strings that contain \u0000, which clients can send.
 *
 * The lock is held until both statements are done: without it, two servers starting at once can both try
 * to create the table, and `if not exists` doesn't stop one of them from failing.
 */
const CREATE_TABLE = `
  select pg_advisory_xact_lock(hashtext('games-server:create-table'));
  create table if not exists games (
    id      text    primary key,
    version integer not null,
    status  text    not null,
    record  json    not null
  );
`;

/**
 * Keeps games in Postgres, one row each. Updates use compare-and-set on `version`: they load the game, run
 * `fn`, and save only if the version is still the same, else they start again. No locks or transactions are
 * held while `fn` runs, and several servers can share one database.
 */
export class PostgresStore implements GameStore {
  readonly #pool: Pool;

  private constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Connect, and create the table if it isn't there. Call `close()` when done. */
  static async open({ pool: config, logger }: PostgresStoreOptions): Promise<PostgresStore> {
    // By default `pg` waits forever for a connection, so requests would hang while the database is down.
    const pool = new Pool({ connectionTimeoutMillis: 10_000, ...config });
    // Without a listener, a broken idle connection would crash the process.
    pool.on('error', (err) => logger.warn({ err }, 'idle database connection failed'));
    try {
      await pool.query(CREATE_TABLE);
    } catch (error) {
      await pool.end();
      throw error;
    }
    return new PostgresStore(pool);
  }

  /** Wait for running queries, then disconnect. The store can't be used afterwards. */
  async close(): Promise<void> {
    await this.#pool.end();
  }

  async get(id: string): Promise<GameRecord | undefined> {
    if (id.includes('\0')) return undefined; // Postgres text can't hold it, so the query would fail
    const { rows } = await this.#pool.query<{ record: GameRecord }>('select record from games where id = $1', [id]);
    return rows[0]?.record;
  }

  async create(record: GameRecord): Promise<void> {
    const { rowCount } = await this.#pool.query(
      'insert into games (id, version, status, record) values ($1, $2, $3, $4) on conflict (id) do nothing',
      [record.id, record.version, record.status, JSON.stringify(record)],
    );
    if (rowCount === 0) throw new Error(`Game ${record.id} already exists`);
  }

  async update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T> {
    // Each time round, a save fails only because another one succeeded, so this always gets there.
    for (;;) {
      const record = await this.get(id);
      if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
      const { version } = record; // read first: `fn` may change the record in place
      const { next, result } = fn(record);
      if (!next) return result;

      assertValidUpdate(id, version, next);
      const { rowCount } = await this.#pool.query(
        'update games set version = $3, status = $4, record = $5 where id = $1 and version = $2',
        [id, version, next.version, next.status, JSON.stringify(next)],
      );
      if (rowCount === 1) return result;
    }
  }

  async ids(): Promise<string[]> {
    const { rows } = await this.#pool.query<{ id: string }>('select id from games');
    return rows.map((row) => row.id);
  }
}
