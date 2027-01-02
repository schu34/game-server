import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import pretty from 'pino-pretty';
import { buildServer } from '#src/app.ts';
import { createStore } from '#src/store.ts';

const port = Number(process.env.PORT ?? 3000);

// Readable lines in a terminal; JSON lines otherwise (piped, or in production), for log tools to parse.
const level = process.env.LOG_LEVEL ?? 'info';
const logger = process.stdout.isTTY ? pino({ level }, pretty({ translateTime: 'HH:MM:ss.l' })) : pino({ level });

const { type: storeType, store, close: closeStore } = createStore(process.env, logger);

// The web app, if `pnpm run build` has built it. While working on it, use `pnpm run dev:web` instead.
const webRoot = fileURLToPath(new URL('../../web/dist', import.meta.url));
const servesWeb = existsSync(webRoot);

const { server, manager } = buildServer({ logger, store, ...(servesWeb ? { webRoot } : {}) });

// Connects to the database, which may hold deadlines from before a restart, or set by another server during a deploy.
await manager.init();

server.listen(port, () => {
  const { port: actualPort } = server.address() as AddressInfo; // PORT=0 picks a free one
  logger.info(
    {
      port: actualPort,
      store: storeType,
      servesWeb,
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
    server.close(() => void closeStore());
    server.closeAllConnections();
  });
}
