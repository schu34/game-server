# games-server

A generic, multi-game, turn-based game server for Node.js (TypeScript, run natively by Node ≥ 24 — no build step).
It supports games with a turn order, games where everyone decides at once, and games that mix the two. The games in
`games/` are proofs of concept that exercise it; each one's rules are described at the top of its `src/index.ts`.

```
pnpm install
pnpm test           # unit + HTTP + e2e tests
pnpm run typecheck
pnpm run lint       # ESLint
pnpm run dev        # server on :3000 (PORT to override)
pnpm run build      # build the web app, which the server then serves too
pnpm run start      # the server as in production: runs until stopped, without restarting when a file changes
pnpm run dev:web    # web app on :5173, for that server (VITE_SERVER_URL to use another)
pnpm run demo       # two bots play tic-tac-toe against the running server
pnpm run demo:undercut  # five bots play Undercut against it
pnpm run demo:blackjack # three bots play blackjack, showing what a player and a spectator each see
pnpm run bench      # load test: 1000 concurrent games for 30s (see apps/dev-server/bench/load.ts for options)
pnpm run format     # Prettier (format:check to only check)
pnpm run db:up      # local Postgres in Docker (db:down stops it, db:reset also deletes its data)
```

## Layout & dependency rules

| Package                          | Purpose                                                                     | Depends on                                                                          |
| -------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `packages/sdk` (`@gs/sdk`)       | Game contract + wire types                                                  | `@noble/hashes`                                                                     |
| `packages/server` (`@gs/server`) | Engine (`core/`) + HTTP/SSE transport on [Hono](https://hono.dev) (`http/`) | `@gs/sdk`, `hono`, `@hono/node-server`, `pino`                                      |
| `packages/store-postgres`        | `GameStore` that keeps games in Postgres                                    | `@gs/server`, `@gs/sdk`, `pg`                                                       |
| `packages/client` (`@gs/client`) | Generic fetch/SSE client                                                    | `@gs/sdk`                                                                           |
| `packages/react` (`@gs/react`)   | React hooks for a web UI: seats, live view, moves, countdown                | `@gs/client`, `@gs/sdk`, `react`                                                    |
| `games/*`                        | POC games, one package each                                                 | `@gs/sdk`; some also use `immer`, or `@gs/client` for a CLI demo (a dev dependency) |
| `apps/dev-server`                | Wires games into the server, with the web app; load test in `bench/`        | `@gs/server`, `@gs/store-postgres`, the games, `pino`, `pino-pretty`                |
| `apps/web`                       | Web app for creating, joining, playing and watching games (React, Vite)     | `@gs/client`, `@gs/react`, `@gs/sdk`, the games' types, `react`, `react-dom`        |

The rules live in each package's `package.json`, and pnpm enforces them: a package can only resolve the
dependencies it declares (internal ones as `workspace:*`), so an undeclared import, such as the server
importing a game, fails to resolve in both Node and `tsc`. The root dev dependencies (`typescript`,
`@types/node`) are visible everywhere. The pnpm version is pinned by `packageManager` in the root
`package.json`.

Only edges between our own packages are restricted. npm packages are fine wherever they make the code
simpler to understand: declare each in the package that uses it, pinned to an exact version.

The server is tested only against
throwaway fixture games (`packages/server/test/fixtures`), never against a real game.

## Writing a game

A game is pure functions over JSON state (`GameDefinition<TState, TMove, TConfig>` in `packages/sdk/src/index.ts`):

- `setup({ players, config, seed, now })` → initial state
- `parseMove(input, state, player)` → `ok(move)` | `err(message)` | `notYourTurn()` — validates an untrusted move from a
  client into a typed `TMove`. It gets every player's moves, so it also decides whose turn it is (the helpers below do
  that for you)
- `applyMove(state, move, player, { now })` → `ok(nextState)` | `err(message)` — applies a parsed move; the main transition
- `activePlayers(state)` → who the game is waiting for (several players = a simultaneous phase). It informs clients, and
  doesn't decide who may move. Until the game is over it must name at least one player, even if there is a
  deadline: the server refuses to save a game that is waiting for nobody
- `outcome(state)` → `null` | `{ winners }` | `{ draw: true }`
- `view?(state, viewer)` → redacted state. **Required for any game with hidden information** (example: `games/blackjack`).
  The server refuses to send a view that has the game's seed in it
- `legalMoves?(state, player)` → every way the player can take their turn now, as a client would send it, but not what they
  can do at any time, such as resigning. The server sends it to that
  player as `legalMoves` in their view, so that clients don't need to know the rules. It doesn't go through `view`, so it
  must not give away anything they can't see
- `parseConfig(input)` → validated config (`undefined` if none was sent); use `noConfig` if the game takes none. Every view
  has it as `config`, so that everyone can see the game's settings: it must not have secrets in it
- `options?` → describes the options in the config: their types, limits, defaults and labels. `GET /game-types` sends it, so
  that clients can make a form for a new game without knowing the game
- `deadline?(state)` / `onDeadline?(state, { now })` → timing primitives (below)
- `phase?(state)` → which turn or round it is, so late moves can be refused (below); only needed if several players
  can act at once, or someone can act out of turn

Register the game in `apps/dev-server/src/app.ts`.

Helpers for writing and testing games:

- `fieldsOf(input)` from `@gs/sdk` gives the fields of an untrusted move, as `unknown`
- `defineOptions({ … })` from `@gs/sdk` makes both `options` and `parseConfig` from a description of the options, which can be
  integers, booleans and time limits. `ConfigOf` gives the config's type. `parseConfig` fills in the options that were left
  out, and rejects any that aren't described
- `isIntegerInRange(value, min, max?)` from `@gs/sdk` checks an untrusted number, and narrows its type
- `nextPlayer(order, player, canPlay?)` from `@gs/sdk` says whose turn is next, skipping players who can't play
- `seededRandom(seed, ...scope)` from `@gs/sdk/random` rolls and shuffles, always the same way for the same seed and scope
- `startGame`, `playMove` and `unwrap` from `@gs/sdk/testing` run a game in a test much as the server would, but
  don't check that states are JSON or that a deadline has passed.
  `playTogether` plays several players' moves chosen from the same view, and fails if `phase` would make the server
  refuse one

### One player at a time: `defineTurnBasedGame`

Most games with a turn order can use this helper (`packages/sdk/src/turn-based.ts`, example: `games/connect-four`).
Write `turn(state)`, which says whose turn it is, instead of `activePlayers`. Everyone else's moves are rejected, so
`parseMove` is only called for the player whose turn it is.

To limit how long each move may take, add `TimedState` to your state type, start with `turnEndsAt: null` in `setup`,
and say what running out of time means:

```ts
turnTimer: {
  limitMs: (state) => state.turnTimeMs, // null for no limit
  onTimeout: (state, player) => ({ ...state, timedOut: player }),
},
```

The helper sets `turnEndsAt` after every move, even one that keeps the turn, and clears it when the game ends.

For a clock that counts all of a player's turns together, like in chess, keep the time that each player has left in state
and return it as the limit. When a turn ends, what's left is `turnEndsAt - now` (example: `games/tic-tac-toe`).

If some moves are allowed out of turn, such as resigning or answering a draw offer, say which
(example: `games/tic-tac-toe`):

```ts
outOfTurn: (move) => 'resign' in move,
```

`parseMove` is then called for every player. If it isn't their turn, only these moves are let through.

Leave them out of `legalMoves`, which lists the ways to take a turn. If such a move can leave the game going, as a draw
offer does, also define `phase` (below), or it would invalidate the move that the other player is choosing. Counting the
turns works, as long as it includes those that end because time ran out.

### Everyone decides at once: `defineSimultaneousGame`

For games with no turn order, where every player decides and then all decisions are processed together
(`packages/sdk/src/simultaneous.ts`, example: `games/two-thirds`). You write:

- `parseDecision(input, state, player)` → validate one decision when it's submitted (same argument order as `parseMove`)
- `resolve(state, decisions, { round, missing, timedOut, now })` → process the whole round

The helper handles the rest: it collects decisions in any order, hides pending decisions from other players and
spectators, tracks who it's waiting on, and resolves when the last decision arrives. Options: `allowRevision`
(change your decision until the round resolves; off by default, and the round doesn't wait for you to),
`deciders` (e.g. leave out eliminated players), and `timeLimitMs` (see below). Clients see `{ round, decided, waitingOn, yourDecision, roundDeadline, game }`.

The engine has no special support for this; the helper produces an ordinary `GameDefinition`. You can still
write a simultaneous game by hand (see `secretPickGame` in the server test fixtures).

### Phases: which turn or round a move is for

A move can reach the server after the game has moved on: the player's time ran out, or the last player's decision
ended the round. It may still be legal, and would then count for a turn or round the player hadn't seen. So every
started game's view has a `phase`, a number, and every move must send back the one from the view it was chosen
from, as `expectedPhase`. If they differ, the move gets a 409.

- By default the phase is the game's version, which changes with every move.
- With `defineSimultaneousGame` it is the round, so that players deciding at the same time don't conflict.
- A game written by hand where players can act at the same time, or out of turn, defines `phase(state)`.
  It must never return to an earlier value once moves made for that one should no longer count, and it's public.

### Timing primitives

Games never read clocks. The server passes `now` into `setup` and `applyMove`, and games store timestamps in state.
To act when time runs out, a game implements both:

- `deadline(state)` → epoch ms when it next needs attention, or `null`
- `onDeadline(state, { now })` → the next state (skip a turn, auto-resolve a round, forfeit a player…)

The server calls `deadline(state)` after every change and saves the result with the game. **The saved deadline is
the source of truth.** In-process timers only make the server act on it promptly:

- A change arms a timer in the process that made it, and cancels the one for the old deadline.
- `manager.init()`, called once at startup, looks in the store at once and then every 5 s
  (`deadlineCheckMs`), and arms timers for deadlines that are coming up or overdue. So a deadline still fires if it
  was set before a restart, or by another server that has since gone. If several servers act on the same
  deadline, only one takes effect. If `onDeadline` or the store fails, it is tried again, less and less often.
- A move is checked against the saved deadline too. A player's move that arrives late is rejected with a 409, and
  applies the deadline if nothing has yet. If something has, the move's `expectedPhase` no longer matches.

Clients see the current deadline as `GameView.deadline`, in the server's time. For a countdown, don't compare it with
the client's own clock, which may be wrong: a started view also has `now`, the server's time when it was made, so
`deadline - now` is the time left when the view arrives (less the network delay).

The helpers do this for you, so few games need to write either. With `defineTurnBasedGame`, use `turnTimer` (above).
With `defineGame`, use `phaseTimer`: it works the same way, except that the clock starts again when `phase` changes, and
`onTimeout` gets every player the game was still waiting for. With `defineSimultaneousGame`, set
`timeLimitMs(state)`: when it expires the round resolves with whatever was submitted, and `resolve`'s `missing` lists
who didn't decide, so each game sets its own policy.

## HTTP API

Player keys are issued once at join time; send them as `Authorization: Bearer <key>`. Only the key's hash is stored.

| Request                                         | Auth     |                                                                                                                    |
| ----------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /game-types`                               |          | registered games, with player limits and options                                                                   |
| `POST /games` `{type, config?}`                 |          | create (lobby); 400 if the game rejects the config                                                                 |
| `POST /games/:id/players` `{name}`              |          | join → `{playerId, key, game}`; auto-starts when full                                                              |
| `POST /games/:id/start`                         | key      | start early (≥ minPlayers)                                                                                         |
| `GET /games/:id[?since=N]`                      | optional | game view, with a player's `legalMoves` if the game lists them; `{unchanged:true}` if version ≤ N                  |
| `POST /games/:id/moves` `{move, expectedPhase}` | key      | submit a move chosen from the view with that `phase`                                                               |
| `GET /games/:id/events`                         | optional | SSE stream of game views: the player's with a key, else the spectator's (`id:` = version; honours `Last-Event-ID`) |

The server saves each game's latest 1,000 moves with the game, as the game's `parseMove` returned them.

Errors are `{error: {code, message}}`: 400 invalid request/move, 401 bad key, 403 not your turn, 404, 409 wrong
status, or the game has moved on since the move's `expectedPhase`.

## Storage

There are two stores: `MemoryStore`, the default, and `PostgresStore`. `MemoryStore` keeps records as
JSON strings, so a game that returns non-serializable state fails immediately. `snapshot()` and
`MemoryStore.fromSnapshot()` save and restore all games.

The store also provides the concurrency control, so the manager takes no locks:

- `init()` prepares the store, such as by creating tables. `manager.init()` calls it at startup.
- `get(id)` returns the latest saved game. It doesn't wait for a change that is still being saved.
- `create(record)` saves a new game at version 0, and fails if the id is taken.
- `update(id, fn)` atomically loads a game, runs `fn` on it and saves the result. `fn` is synchronous and
  free of side effects, so a store may run it again: `MemoryStore` does it all without awaiting, while
  `PostgresStore` uses compare-and-set on `version` (which every saved change increases) and retries.
- `dueBy(time)` lists the games whose saved deadline is at or before `time`.

Timers, change events, logs and counters run after the save, once per saved change. Change events are still
per process: a server isn't told about changes that another process makes to a shared store, so its SSE
streams miss them. Deadlines don't have this problem (see Timing primitives).

`PostgresStore` keeps one row per game in a `games` table, which it creates if needed. The dev server picks
its store from the `STORE` variable: `memory` (the default) or `postgres`, which also needs `DATABASE_URL`. It
won't start if those are wrong or it can't connect, rather than fall back to memory and lose games:

```
pnpm run db:up
STORE=postgres DATABASE_URL=postgres://postgres:postgres@localhost:5432/games pnpm run dev
```

To use it in a server of your own:

```ts
const store = new PostgresStore({ poolConfig: { connectionString: process.env.DATABASE_URL }, logger });
const { server, manager } = createGameServer({ registry, store, logger });
await manager.init();
// on shutdown, after closing the server: await store.close();
```

The tests that use it need a real Postgres and are skipped without one, except in CI. `pnpm run db:up` starts one in
Docker (`compose.yaml`). The tests use a temporary schema, so they leave its other data alone:

```
pnpm run db:up
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/games pnpm test
```

To add a store, run the contract suite (`testStoreContract` from `@gs/server/store-contract`) against it.

## Logging

The server logs JSON lines with [pino](https://getpino.io), at the level in `LOG_LEVEL` (default `info`;
tests run with `silent`). Pass your own `logger` in `GameServerOptions` to change where they go.
`pnpm run dev` pretty-prints them when it runs in a terminal.

| Level   | What                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------ |
| `error` | 500s and failing deadline handlers, with stacks                                                  |
| `warn`  | a push to a live stream failing                                                                  |
| `info`  | games starting and finishing, requests rejected with a 4xx (with the error code), the stats line |
| `debug` | every request, games created, players joining, moves, deadlines, streams opening and closing     |
| `trace` | verbose mode: adds each request body, cut to 1,024 characters                                    |

Requests carry the route pattern, game id, status, duration and a request id, which is also returned in
the `x-request-id` header. Keys, the `Authorization` header and response bodies are never logged. Each move
is logged at `debug`, as the game's `parseMove` returned it, so a client can't put anything else in the log.
It's off by default because in a hidden-information game a move is a secret until it's revealed; anyone who
can read the logs can read the store anyway.

For debugging a client, `LOG_LEVEL=trace` is a verbose mode that also logs each request body, including
invalid and rejected ones, on a `request body` line with the same request id. Bodies are cut to 1,024
characters with control characters escaped, and a body is logged only if the server read it, so one over
the size limit isn't. Response bodies are never logged: the join response carries the player's key.

Every 10 s (`statsIntervalMs`) the server logs a `stats` line: requests per second by status class,
open streams, games started and finished, moves, event-loop utilization and delay, and memory. It counts only what
this process did, so a game that started before a restart, or on another server, can finish without having started.
Event-loop utilization near 1 means the server is saturated. Connections it never accepted don't show up in
its logs at all, so watch utilization rather than waiting for errors.

## Deploying

Render deploys `main` as one service, which serves both the API and the web app. To try a PR before merging it, add the
`render-preview` label: Render then deploys that PR at its own URL until the label is removed or the PR is closed. Other
PRs aren't deployed. `AGENTS.md` has the details.

## Not in v1

Persistent accounts, per-player SSE streams for browsers' `EventSource` (which can't send a key; the
`fetch`-based `@gs/client` can), and removing finished or abandoned games.
