import type { AddressInfo } from 'node:net';
import { PostgresStore } from '@gs/store-postgres';
import { pino } from 'pino';
import pretty from 'pino-pretty';
import { buildServer } from './app.ts';

const port = Number(process.env.PORT ?? 3000);

// Readable lines in a terminal; JSON lines otherwise (piped, or in production), for log tools to parse.
const level = process.env.LOG_LEVEL ?? 'info';
const logger = process.stdout.isTTY ? pino({ level }, pretty({ translateTime: 'HH:MM:ss.l' })) : pino({ level });

// With DATABASE_URL, games are kept in Postgres. If it can't be reached, `init` below fails: quietly falling back
// to memory would lose games. Without it, games are kept in memory and gone when the server stops.
const databaseUrl = process.env.DATABASE_URL;
const store = databaseUrl ? new PostgresStore({ poolConfig: { connectionString: databaseUrl }, logger }) : undefined;

const { server, manager } = buildServer({ logger, store });

// Connects to the database, which may hold games from before a restart, with deadlines that passed meanwhile.
await manager.init();

server.listen(port, () => {
  const { port: actualPort } = server.address() as AddressInfo; // PORT=0 picks a free one
  logger.info(
    {
      port: actualPort,
      store: store ? 'postgres' : 'memory',
      gameTypes: manager.registry.list().map((g) => g.type),
    },
    `Game server listening on http://localhost:${actualPort}`,
  );
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) return; // Ctrl-C can arrive twice: from the terminal, and passed on by pnpm
    closing = true;
    logger.info({ signal }, 'shutting down');
    manager.close();
    server.close(() => void store?.close());
    server.closeAllConnections();
  });
}
