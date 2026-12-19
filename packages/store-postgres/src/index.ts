import { ErrorCode } from '@gs/sdk';
import {
  assertValidUpdate,
  GameError,
  type GameDeadline,
  type GameRecord,
  type GameStore,
  type GameUpdate,
  type Logger,
} from '@gs/server';
import { Pool, type PoolConfig } from 'pg';

export type PostgresStoreOptions = {
  /** Connection settings, usually just `connectionString`. Passed to `pg`'s `Pool`. */
  poolConfig: PoolConfig;
  /** Told when an idle connection breaks (e.g. the database restarted). The pool replaces it by itself. */
  logger: Logger;
};

/**
 * `record` is the whole game. `version` and `deadline` are copies of its fields, for queries to use.
 *
 * It's `json`, not `jsonb`, because `jsonb` rejects strings that contain \u0000, which clients can send.
 *
 * The lock is held until all the statements are done: without it, two servers starting at once can both try
 * to create the table, and `if not exists` doesn't stop one of them from failing.
 */
const CREATE_TABLE = `
  select pg_advisory_xact_lock(hashtext('games-server:create-table'));
  create table if not exists games (
    id      text    primary key,
    version integer not null,
    deadline double precision, -- epoch ms, as in JavaScript
    record  json    not null
  );
  create index if not exists games_deadline on games (deadline) where deadline is not null;
`;

/**
 * Keeps games in Postgres, one row each. Updates use compare-and-set on `version`: they load the game, run
 * `fn`, and save only if the version is still the same, else they start again. No locks or transactions are
 * held while `fn` runs, and several servers can share one database.
 */
export class PostgresStore implements GameStore {
  readonly #pool: Pool;

  /** Doesn't connect yet: the first query does, normally `init`'s. Call `close()` when done. */
  constructor({ poolConfig, logger }: PostgresStoreOptions) {
    // By default `pg` waits forever for a connection, so requests would hang while the database is down.
    this.#pool = new Pool({ connectionTimeoutMillis: 10_000, ...poolConfig });
    // Without a listener, a broken idle connection would crash the process.
    this.#pool.on('error', (err) => logger.warn({ err }, 'idle database connection failed'));
  }

  /** Create the table if it isn't there. Rejects if the database can't be reached. */
  async init(): Promise<void> {
    await this.#pool.query(CREATE_TABLE);
  }

  /** Wait for running queries, then disconnect. The store can't be used afterwards. */
  async close(): Promise<void> {
    await this.#pool.end();
  }

  async get(id: string): Promise<GameRecord | undefined> {
    if (id.includes('\0')) return undefined; // no game has such an id, and Postgres would reject the query
    const { rows } = await this.#pool.query<{ record: GameRecord }>('select record from games where id = $1', [id]);
    return rows[0]?.record;
  }

  async create(record: GameRecord): Promise<void> {
    const { rowCount } = await this.#pool.query(
      'insert into games (id, version, deadline, record) values ($1, $2, $3, $4) on conflict (id) do nothing',
      [record.id, record.version, record.deadline, JSON.stringify(record)],
    );
    if (rowCount === 0) throw new Error(`Game ${record.id} already exists`);
  }

  async update<T>(id: string, fn: (record: GameRecord) => GameUpdate<T>): Promise<T> {
    // Each time round, a save fails only because another one succeeded, so this always gets there.
    for (;;) {
      const record = await this.get(id);
      if (!record) throw new GameError(ErrorCode.NOT_FOUND, 'Game not found');
      const { next, result } = fn(record);
      if (!next) return result;

      assertValidUpdate(id, record.version, next);
      const { rowCount } = await this.#pool.query(
        'update games set version = $3, deadline = $4, record = $5 where id = $1 and version = $2',
        [id, record.version, next.version, next.deadline, JSON.stringify(next)],
      );
      if (rowCount === 1) return result;
    }
  }

  async dueBy(time: number): Promise<GameDeadline[]> {
    const { rows } = await this.#pool.query<GameDeadline>(
      'select id, version, deadline from games where deadline <= $1 order by deadline',
      [time],
    );
    return rows;
  }
}
