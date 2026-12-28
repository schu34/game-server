/**
 * Tic-tac-toe for two players, on a 3 by 3 board. The first to join plays X and goes first.
 *
 * - A move is `{ "cell": 0-8 }`, counted along the rows from the top left. The cell must be empty.
 * - Three in a row, column or diagonal wins. A full board without one is a draw.
 * - With `turnTimeMs` set, running out of time loses the game. By default there is no limit.
 */
import { produce } from 'immer';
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

export type Mark = 'X' | 'O';
export type Cell = Mark | null;

export type TicTacToeState = TimedState & {
  board: Cell[];
  marks: { [player: PlayerId]: Mark };
  turn: PlayerId;
  /** Time allowed per turn, or null for no limit. */
  turnTimeMs: number | null;
  /** The player who ran out of time, and so lost. */
  timedOut: PlayerId | null;
};

export type TicTacToeConfig = { turnTimeMs: number | null };

export type TicTacToeMove = { cell: number };

// prettier-ignore
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // columns
  [0, 4, 8], [2, 4, 6],            // diagonals
] as const;

export function winningMark(board: readonly Cell[]): Mark | null {
  for (const [a, b, c] of LINES) {
    const mark = board[a];
    if (mark && mark === board[b] && mark === board[c]) return mark;
  }
  return null;
}

const opponentOf = (state: TicTacToeState, player: PlayerId): PlayerId => nextPlayer(Object.keys(state.marks), player);

function parseConfig(input: unknown): Result<TicTacToeConfig> {
  const options = parseOptions(input, { turnTimeMs: null });
  if (!options.ok) return options;
  const { turnTimeMs } = options.value;
  if (!isValidTimeLimit(turnTimeMs)) {
    return err('turnTimeMs must be a positive integer or null');
  }
  return ok({ turnTimeMs });
}

function outcome(state: TicTacToeState): Outcome | null {
  if (state.timedOut !== null) return { winners: [opponentOf(state, state.timedOut)] };
  const mark = winningMark(state.board);
  if (mark) {
    const winner = Object.keys(state.marks).find((player) => state.marks[player] === mark)!;
    return { winners: [winner] };
  }
  return state.board.every((cell) => cell !== null) ? { draw: true } : null;
}

export const ticTacToe = defineTurnBasedGame<TicTacToeState, TicTacToeMove, TicTacToeConfig>({
  type: 'tic-tac-toe',
  minPlayers: 2,
  maxPlayers: 2,
  parseConfig,

  setup({ players, config: { turnTimeMs } }) {
    const [x, o] = players as [PlayerId, PlayerId];
    return {
      board: Array<Cell>(9).fill(null),
      marks: { [x]: 'X', [o]: 'O' },
      turn: x,
      turnTimeMs,
      turnEndsAt: null,
      timedOut: null,
    };
  },

  parseMove(input, state): Result<TicTacToeMove> {
    const { cell } = fieldsOf(input);
    if (!isIntegerInRange(cell, 0, 8)) return err('Move must be { "cell": 0-8 }');
    if (state.board[cell] !== null) return err(`Cell ${cell} is already taken`);
    return ok({ cell });
  },

  legalMoves: ({ board }) => board.flatMap((mark, cell): TicTacToeMove[] => (mark === null ? [{ cell }] : [])),

  applyMove(state, { cell }, player) {
    return ok(
      produce(state, (draft) => {
        draft.board[cell] = state.marks[player]!;
        draft.turn = opponentOf(state, player);
      }),
    );
  },

  turn: (state) => state.turn,

  outcome,

  turnTimer: {
    limitMs: (state) => state.turnTimeMs,
    /** Running out of time loses the game. */
    onTimeout: (state, player) => ({ ...state, timedOut: player }),
  },
});

/** Render a board as text, e.g. for a CLI. */
export function renderBoard(board: readonly Cell[]): string {
  const rows = [0, 3, 6].map((start) =>
    board
      .slice(start, start + 3)
      .map((cell, i) => ` ${cell ?? start + i} `)
      .join('|'),
  );
  return rows.join('\n---+---+---\n');
}
