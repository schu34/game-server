/**
 * Connect 4: take turns dropping a disc into one of seven columns. The first player with four of their
 * discs in a row, in any direction, wins. If the board fills up first, it's a draw.
 * With a time limit, running out of time loses the game.
 */
import {
  defineTurnBasedGame,
  err,
  fieldsOf,
  isIntegerInRange,
  isValidTimeLimit,
  nextPlayer,
  ok,
  parseOptions,
  type Outcome,
  type PlayerId,
  type Result,
  type TimedState,
} from '@gs/sdk';

export const COLUMNS = 7;
export const ROWS = 6;

export type Disc = 'red' | 'yellow';

/** Time allowed per turn, or null for no limit. */
export type Config = { turnTimeMs: number | null };

export type ConnectFourState = TimedState & {
  /** The discs in each column, left to right. Each column goes from the bottom up, and has no entry for an empty space. */
  columns: Disc[][];
  discs: { [player: PlayerId]: Disc };
  /** Whose turn it is. Once the game is over, whoever would have been next. */
  turn: PlayerId;
  /** Its disc is the top one in that column. */
  lastMove: ConnectFourMove | null;
  turnTimeMs: number | null;
  /** The player who ran out of time, and so lost. */
  timedOut: PlayerId | null;
};

/** Columns are numbered from 0, on the left. */
export type ConnectFourMove = { column: number };

/** Right, up, and both diagonals: the other four directions find the same lines from their other end. */
const DIRECTIONS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
] as const;

/** The colour with four in a row, if any. */
export function winningDisc(columns: readonly (readonly Disc[])[]): Disc | null {
  for (const [x, column] of columns.entries()) {
    for (const [y, disc] of column.entries()) {
      for (const [dx, dy] of DIRECTIONS) {
        if ([1, 2, 3].every((i) => columns[x + i * dx]?.[y + i * dy] === disc)) return disc;
      }
    }
  }
  return null;
}

function outcome({ columns, discs, timedOut }: ConnectFourState): Outcome | null {
  if (timedOut !== null) return { winners: Object.keys(discs).filter((player) => player !== timedOut) };
  const disc = winningDisc(columns);
  if (disc) return { winners: Object.keys(discs).filter((player) => discs[player] === disc) };
  return columns.every((column) => column.length === ROWS) ? { draw: true } : null;
}

export const connectFour = defineTurnBasedGame<ConnectFourState, ConnectFourMove, Config>({
  type: 'connect-four',
  minPlayers: 2,
  maxPlayers: 2,

  parseConfig(input): Result<Config> {
    const options = parseOptions(input, { turnTimeMs: null });
    if (!options.ok) return options;
    const { turnTimeMs } = options.value;
    if (!isValidTimeLimit(turnTimeMs)) {
      return err('turnTimeMs must be a positive integer or null');
    }
    return ok({ turnTimeMs });
  },

  setup({ players, config }) {
    const [first, second] = players as [PlayerId, PlayerId];
    return {
      columns: Array.from({ length: COLUMNS }, () => []),
      discs: { [first]: 'red', [second]: 'yellow' },
      turn: first,
      lastMove: null,
      turnTimeMs: config.turnTimeMs,
      turnEndsAt: null,
      timedOut: null,
    };
  },

  parseMove(input, state): Result<ConnectFourMove> {
    const { column } = fieldsOf(input);
    if (!isIntegerInRange(column, 0, COLUMNS - 1)) return err(`Move must be { "column": 0-${COLUMNS - 1} }`);
    if (state.columns[column]!.length === ROWS) return err(`Column ${column} is full`);
    return ok({ column });
  },

  legalMoves: ({ columns }) =>
    columns.flatMap((discs, column): ConnectFourMove[] => (discs.length < ROWS ? [{ column }] : [])),

  applyMove(state, move, player) {
    const columns = state.columns.map((column, x) => (x === move.column ? [...column, state.discs[player]!] : column));
    const turn = nextPlayer(Object.keys(state.discs), player);
    return ok({ ...state, columns, turn, lastMove: move });
  },

  turn: (state) => state.turn,
  outcome,

  turnTimer: {
    limitMs: (state) => state.turnTimeMs,
    onTimeout: (state, player) => ({ ...state, timedOut: player }),
  },
});
