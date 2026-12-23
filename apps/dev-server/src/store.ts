import { MemoryStore, type GameStore, type Logger } from '@gs/server';
import { PostgresStore } from '@gs/store-postgres';

export type SelectedStore = {
  type: 'memory' | 'postgres';
  store: GameStore;
  /** Release the store's connections, if it has any. */
  close(): Promise<void>;
};

/**
 * The one place that decides where games are kept. STORE selects it:
 *
 * - `memory` (the default): games are gone when the server stops.
 * - `postgres`: needs DATABASE_URL.
 *
 * Throws if the settings are wrong, rather than falling back to another store, which could lose games.
 * Doesn't connect: `GameManager.init` does, and rejects if the database can't be reached or refuses the login.
 */
export function createStore(env: NodeJS.ProcessEnv, logger: Logger): SelectedStore {
  const type = env.STORE || 'memory';
  switch (type) {
    case 'memory':
      if (env.DATABASE_URL && !env.STORE) {
        logger.warn(
          'DATABASE_URL is set but STORE is not, so games are only kept in memory. Set STORE=postgres to use it',
        );
      }
      return { type, store: new MemoryStore(), close: async () => {} };
    case 'postgres': {
      const store = new PostgresStore({ poolConfig: { connectionString: databaseUrl(env) }, logger });
      return { type, store, close: () => store.close() };
    }
    default:
      throw new Error(`STORE must be "memory" or "postgres", not "${type}"`);
  }
}

/** Checked here because `pg`'s own error for a malformed URL can print it, password included. */
function databaseUrl({ DATABASE_URL: url }: NodeJS.ProcessEnv): string {
  if (!url) throw new Error('STORE=postgres needs DATABASE_URL');
  if (!URL.canParse(url) || !/^postgres(ql)?:$/.test(new URL(url).protocol)) {
    throw new Error('DATABASE_URL must look like postgres://user:password@host:port/database');
  }
  return url;
}
