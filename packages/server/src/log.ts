import { pino, type Logger } from 'pino';

export type { Logger };

/**
 * The logger used when none is passed in: JSON lines on stdout, at `LOG_LEVEL` (default `info`).
 * Pass your own (for example with pino-pretty, or a different destination) through the options.
 *
 * What gets logged, by level:
 * - error: unexpected failures (500s, deadline handlers that throw), with stacks.
 * - warn:  things that went wrong but were handled (a push to a live stream failing).
 * - info:  games starting and finishing, requests rejected with a 4xx, periodic stats.
 * - debug: every request, game created, player joined, each move (as the game parsed it) and deadline,
 *          streams opening and closing.
 * - trace: verbose mode. Adds each request body, cut to 1,024 characters.
 *
 * Never logged: player keys, the Authorization header, and response bodies. Moves are logged only at debug,
 * after the game has parsed them, and raw request bodies only at trace, because a move in a
 * hidden-information game is a secret until it's revealed.
 */
export function defaultLogger(): Logger {
  return pino({ level: process.env.LOG_LEVEL ?? 'info' });
}
