# AGENTS.md

Guidance for coding agents (and humans) changing this repo. `README.md` is the reference for the
game contract, timing primitives and HTTP API; this file says how to change things without breaking
the design. When the two disagree, fix whichever is wrong in the same change.

## What this project is

A **generic** turn-based game server. The server is the product. The games in `games/` are
proofs of concept that exercise it. Every change should keep the server knowing nothing about any
specific game.

## Before you finish any change

```
pnpm run typecheck      # tsc, no emit
pnpm test               # every unit, HTTP and e2e test
pnpm run lint           # ESLint
pnpm run format:check   # Prettier; `pnpm run format` fixes it
pnpm run build          # any package with a build script (the web app)
```

After changing a store or `GameStore`, also run the tests against Postgres, or its tests are skipped:
`pnpm run db:up`, then set `TEST_DATABASE_URL` as the README's Storage section shows.

All of these must pass, and CI (`.github/workflows/ci.yml`) runs them on every PR. Don't skip or
weaken a failing test to get there; fix the cause, or say plainly that you couldn't.

## Rules that apply everywhere

- **No build step.** Node runs the TypeScript directly (type stripping). That means:
  - Only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties. For an
    enum, use an `as const` object plus a type of the same name (see `ErrorCode` in
    `packages/sdk/src/index.ts`).
  - Import a package's own files from its root, with the extension: `#src/core/errors.ts`, never `./errors.ts`. ESLint
    rejects relative imports, because they could reach into another package. The `imports` field in each
    `package.json` defines `#src/*`, and `#test/*` where tests share files. Type-only imports use `import type` (or
    `type` on the specifier), because `verbatimModuleSyntax` is on.
- **Respect the dependency boundaries** in the README table. Each package's `package.json` declares
  what it may depend on (internal packages as `workspace:*`), and pnpm enforces it: an undeclared
  import fails to resolve. If a change seems to need a new edge between our packages (say, the server
  importing a game), the design is wrong. Don't add the dependency just to make the import resolve.
- **npm packages are fine when they make the code simpler to understand.** Only edges between our
  own packages are restricted (above). Declare a package only in the package that uses it, pin an
  exact version that has been published for at least two weeks, and update the README table. Prefer a
  well-known library over writing the same thing by hand.
- **State is JSON.** Everything stored must survive `JSON.stringify` and `JSON.parse`. `MemoryStore`
  stores strings on purpose, so a violation fails fast. Don't work around it.
- **Tests never race a real timer.** A test must not need something to finish before a real timer fires: on a busy
  machine it won't. If the timer runs in the test's process, mock the clock; otherwise wait for an event. Real
  timers are fine as generous limits on a wait. In tests that go through the HTTP server, mock only `Date`: Node's
  mocked `setTimeout` breaks there.
- **Test `packages/react` and `apps/web` with Vitest, and everything else with `node:test`.** Node can't load `.tsx`
  files, and those two never run in it. Find things on the page as a player would, by label or role, with Testing Library.
- **Use the shared types.** Wire types (`GameView`, `ErrorResponse`, `ErrorCode`…) live in
  `@gs/sdk` and are used by both the server and the client. Narrow `GameView` on `status` before
  reading `state`: a lobby has no state. Never cast that away.

## Modifying the server (`packages/server`)

- **`core/` is transport-agnostic.** `GameManager` must not know about HTTP, Hono or SSE. Transport
  code goes in `http/`, which turns `GameError`s into responses in one place (`app.onError`).
- **Every change to a game goes through `GameManager.#update`,** which calls the store's atomic
  `update` (new games use `store.create`). The manager holds no locks: concurrency control belongs to
  the store. The callback gets the saved record and returns the next one, or `next: null` for no change.
  `#update` sets `version` and `updatedAt`; every saved change must increase `version`, because a store
  may use it as its compare-and-set token.
- **Update callbacks are synchronous and have no side effects.** A store may run one several times and
  keep only the last run. They can't edit the record they are given, which is read-only: return a new
  one. Load and validate inside the callback, never before it. Log, count, emit and
  arm timers only after `#update` resolves.
- **Saved changes can be reported out of order.** Anything that runs after `#update` must cope with a
  newer change having got there first. `#schedule` ignores a record older than the one its timer came
  from, and `onChange` listeners must `get()` the game rather than trust the version they are given.
- **The saved `deadline` is the source of truth,** not the timers. Timers may be missing, late or duplicated, so
  anything that acts on a deadline goes through `#expire`, inside an update, which checks the saved record. Any new
  way for a player to change an active game must call it first, as `move` does.
- **A player's change says which state it was made for.** `move` requires the `expectedPhase` of the view the move
  was chosen from and rejects it if the game has moved on. Any new way for a player to change an active game must
  do the same, and it stays required: a client that could leave it out would lose the protection unnoticed.
- **A new `GameStore` must pass the contract suite.** Call `testStoreContract` from
  `@gs/server/store-contract` (`packages/server/test/fixtures/store-contract.ts`) with it, as
  `packages/store-postgres/test/store.test.ts` does. A new promise
  the manager relies on goes in that suite.
- **Every outgoing state goes through the game's `view`.** That covers responses, SSE and anything
  new you add. Never send the raw record: key hashes, the seed and the move log stay server-side.
  The tests assert this; keep them passing and extend them for new endpoints.
- **`legalMoves` is the one private thing sent that doesn't go through `view`.** Send it only to the player it was made for, never
  to anyone else or to spectators, and don't log it.
- **The game decides who may make a move,** in `parseMove`. The server checks the key, status, deadline and
  phase, but never the turn: `activePlayers` only says who the game is waiting for.
- **Treat game code as untrusted input to the engine.** Call `parseConfig` and `parseMove` before
  using client input, and `assertJson` whatever a game returns, exactly as the existing paths do.
- **Log through the injected `logger`** (pino), never `console`. Use structured fields (`gameId`,
  `player`…) rather than formatting them into the message. Never log keys, the `Authorization` header or
  response bodies. Log a move only after the game has parsed it, and only at `debug`; raw request bodies
  only at `trace`, through `bodyForLog`. Pick the level from the table in the README.
- **Errors are `GameError(ErrorCode.X, message)`.** Pick the code by meaning (`CONFLICT` for wrong
  status or version, `NOT_YOUR_TURN`, `INVALID_MOVE`…). Use `INTERNAL` only for bugs, since its
  message is hidden from clients. A new code needs an HTTP status in `STATUS_BY_CODE`.
- **Keep the wire API stable.** Changing a route, status code, error body or event format breaks
  clients. If you must, update `@gs/client`, the README API table and the HTTP tests in the same
  change.
- **Test with fixtures, not real games.** Server tests use the throwaway games in
  `packages/server/test/fixtures/games.ts`. Add a fixture when you need a new behaviour; never import
  a game from `games/`.

## Creating a new game

1. **Scaffold** `games/<name>/` with `src/index.ts` and `test/rules.test.ts`, plus a `package.json`
   named `@gs/game-<name>` with `"type": "module"`, `"imports": { "#src/*": "./src/*" }`,
   `"exports": "./src/index.ts"` and one dependency, `"@gs/sdk": "workspace:*"`. Copy `games/two-thirds` or `games/connect-four` as a starting point.
   Run `pnpm install` so the workspace link exists.
2. **Pick the shape.**
   - Players take turns → `defineTurnBasedGame` (see `games/connect-four`). It rejects moves out of turn.
     Pass the turn with `nextPlayer`; if the order matters, keep it in state as an array.
     If some moves are allowed out of turn (resigning, draw offers), say which with `outOfTurn` (see `games/tic-tac-toe`), leave them out of
     `legalMoves`, and test each from a player whose turn it isn't. Define `phase` too if the game can go on after one.
   - Some of each (place your ships together, then take turns to fire) → `defineGame`, with a `phase` that stays the
     same until everyone deciding together has decided. The server doesn't check turns, so `parseMove` must: return
     `notYourTurn()` for every move the player can't make now.
   - Everyone decides, then the round resolves → `defineSimultaneousGame` (see `games/two-thirds`).
     Don't hand-roll pending decisions; the helper already hides them, tracks who it's waiting on and sets
     `phase`. Leave `phase` out of a `defineGame` game unless several players can act at once, or out of turn.
3. **Keep it pure.** The game contains only functions of their arguments:
   - No I/O, no `Date.now()`, no `Math.random()`, no module-level mutable state.
   - Time comes in as `now`; store any timestamps you need in state.
   - Randomness comes from `setup`'s `seed`. Keep the seed in state, and use `seededRandom(state.seed, …scope)`
     from `@gs/sdk/random` for every roll and shuffle; there is no other RNG state to keep. Each scope must be unique
     within a game (such as the round number and, if each player rolls, the player), or the results repeat. Don't write
     your own generator: with a weak one, players can work out hidden cards from the ones they see. The seed is secret,
     so a game that keeps it needs `view`: the server refuses to send anything with the seed in it. Clients can read your code, so
     assume that they know the scope. Tests make a seed with `testSeed`.
   - Never mutate the state you were given; return a new one. For nested updates, use Immer's
     `produce`, as the existing games do. Add it with `pnpm --filter <package> add --save-exact immer@<version>`,
     pinned like any other dependency. Flat state can keep using spreads.
4. **Validate in `parseMove` / `parseDecision`,** both shape and legality in the current state (for
   example, that the cell is empty). Read the input's fields with `fieldsOf` and check numbers with
   `isIntegerInRange`. They return `err(message)` and never throw. `applyMove` then receives a
   typed move. Return only the fields the move needs, never `input` itself: the parsed move is saved with the game. Annotate the return type of every parse function, `parseConfig` included,
   even when it's written inline (`parseMove(input, state): Result<Move>`). Without it, a mistyped
   field is reported on the function's first line or where it's passed to `defineGame`, not at the
   `return`. If a player's options are few enough to list, implement `legalMoves` too (see `games/connect-four`), so that
   clients needn't know the rules. `startGame` and `playMove` then check in your tests that `parseMove`
   accepts every move listed; they can't tell if one is missing. (`defineSimultaneousGame` doesn't have it.)

   **What if there are too many to list?** Export the rule as a function, and call it from both `parseMove` and the UI, so that
   neither has its own copy (see `canPlace` in `games/battleship` and `beats` in `games/liars-dice`). It should take only what
   it needs, and all of that must be in the player's own view: a UI doesn't have the state. The server still checks every move.

5. **Declare config honestly.** Describe the options with `defineOptions`, which makes `options`, for clients to show, and
   `parseConfig`, which checks a config and fills in your defaults (see `games/liars-dice`). If some options can't go
   together, call that `parseConfig` in your own, then check the rest. If an option isn't an integer, a boolean or a time
   limit, write `parseConfig` by hand, and leave out `options`. If the game takes no config, use `noConfig`. Everyone can
   see the config, spectators included.
6. **Hidden information needs `view`.** If any player shouldn't see part of the state (hands, secret
   picks, pending decisions), implement `view(state, viewer)` and test it for another player _and_
   for a spectator (`viewer === null`). The default view exposes everything. `activePlayers` is
   public too, so don't leak secrets through it.

   **Should you keep the last move?** Clients get only the latest state, and may miss some in between, so they can't work
   out what just happened. The server doesn't send the last move either, because it may be secret. Ask whether a player
   who looks away for one move can tell from the view what happened:
   - No, because the position doesn't show it (a disc dropped among others, pieces that were taken) → add
     `lastMove: Move | null` to your state, and set it in `applyMove` (see `games/checkers`).
   - Yes, because the view already lists the moves (the bids in `games/liars-dice`, the shots in `games/battleship`) →
     leave it out. The last one in the list is the last move.
   - The result matters more than the move (a round is settled, hands are revealed) → keep the results in a `history`
     instead (see `games/two-thirds`). `defineSimultaneousGame` games are always like this: the last move is only whoever
     decided last.
   - The move is secret, or part of it is → never show it as it is. `view` must hide it or leave it out.

7. **Decide what happens when a player stops responding.** Without a time limit, the game waits for them forever.
   Take the limit from the config, as a `timeLimit` option.
   - With `defineTurnBasedGame`, use `turnTimer`, and add `TimedState` to your state (see `games/connect-four`).
   - With `defineSimultaneousGame`, use `timeLimitMs`.
   - With `defineGame`, use `phaseTimer`, also with `TimedState`: it restarts the clock when `phase` changes.
   - For a clock that counts all of a player's turns together, use the same timers, with the time they have left as the
     limit (see `games/tic-tac-toe`).
   - Write `deadline` and `onDeadline` yourself only if none of these fit.
8. **Use `type` aliases, not `interface`,** for state and config, so TypeScript can check them
   against `Json`.
9. **Test the rules directly** in `test/rules.test.ts`: `startGame` and `playMove` from
   `@gs/sdk/testing` call the game as the server does, and `unwrap` gets a result's value. If players can
   act at the same time, play those moves with `playTogether`, which also checks `phase`. Cover
   wins, draws, illegal moves, turn order and every branch of `view`. If a player can be left without a legal move (stalemate, a forced
   pass), test that too: the server can't tell, and the game would wait for them forever.
   Game tests need only `@gs/sdk` and `node:*`.
10. **Wire it up** in `apps/dev-server`: add the package to its `package.json` as `workspace:*`, register it in
    `src/app.ts`, and add an end-to-end test under
    `apps/dev-server/test/` that plays a game over HTTP with `@gs/client`; `useTestServer` runs the server.
11. **Give it a web UI** (optional) in `apps/web`: a `GameUi` in `src/games/<name>.tsx`, registered in `src/games.ts`.
    - Don't repeat its rules: use `legalMoves` if the game has it, or functions that the game exports.
      Otherwise, let the server refuse a move.
    - Keep a choice the player hasn't sent yet in `usePhaseState`, so that it's dropped when the turn or round ends.
    - Show everything that has happened since the player last looked, not only the last entry in a list of results: one
      update can add several (see `blackjack.tsx`).
12. **Describe the rules** in a comment at the top of `src/index.ts`. The README doesn't list the games. A CLI demo
    (`cli/play.ts` and a `demo:<name>` script) is optional.

## Commits and PRs

Keep commits small and readable, one idea each. Review fixes go in new commits titled
`Address review: …`, not amended into old ones. The PRs are a stack managed with `gh stack`: push
with `gh stack push`, not plain `git push`.

## Preview deploys

Render deploys `main` as the `game-server` service. A PR gets its own copy only if it has the `render-preview` label,
so add the label only when asked to:

```
gh pr edit <number> --add-label render-preview      # create the preview
gh pr edit <number> --remove-label render-preview   # delete it
```

Render rebuilds the preview on every push, and deletes it when the PR is merged or closed. When asked for a preview, wait
for its deploy to finish, then give its URL. To find it, list the Render services with previews included.
If none appears, check that the service's `previews.generation` is still `manual`. That's set in the Render dashboard
(Previews > Pull Request Previews), not in this repo.

A preview copies the service's environment variables. There are none today, so each preview keeps its own games in memory,
and loses them when it restarts. If `game-server` is ever given a `DATABASE_URL`, its previews would share that
database: give them their own first.
