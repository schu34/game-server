import { produce } from 'immer';
import { defineGame, err, ok, type Outcome, type PlayerId, type Result } from '@gs/sdk';

export type Mark = 'X' | 'O';
export type Cell = Mark | null;

export type TicTacToeState = {
  board: Cell[];
  marks: { [player: PlayerId]: Mark };
  turn: PlayerId;
  /** Time allowed per turn, or null for no limit. */
  turnTimeMs: number | null;
  /** When the current turn runs out (epoch ms), or null for no limit. */
  turnEndsAt: number | null;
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

const opponentOf = (state: TicTacToeState, player: PlayerId): PlayerId =>
  Object.keys(state.marks).find((p) => p !== player)!;

const turnEnd = (turnTimeMs: number | null, now: number) => (turnTimeMs === null ? null : now + turnTimeMs);

function parseConfig(input: unknown): Result<TicTacToeConfig> {
  const { turnTimeMs = null } = (input ?? {}) as { turnTimeMs?: unknown };
  if (turnTimeMs !== null && (!Number.isSafeInteger(turnTimeMs) || (turnTimeMs as number) < 1)) {
    return err('turnTimeMs must be a positive integer or null');
  }
  return ok({ turnTimeMs: turnTimeMs as number | null });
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

export const ticTacToe = defineGame<TicTacToeState, TicTacToeMove, TicTacToeConfig>({
  type: 'tic-tac-toe',
  minPlayers: 2,
  maxPlayers: 2,
  parseConfig,

  setup({ players, config: { turnTimeMs }, now }) {
    const [x, o] = players as [PlayerId, PlayerId];
    return {
      board: Array<Cell>(9).fill(null),
      marks: { [x]: 'X', [o]: 'O' },
      turn: x,
      turnTimeMs,
      turnEndsAt: turnEnd(turnTimeMs, now),
      timedOut: null,
    };
  },

  parseMove(input, state): Result<TicTacToeMove> {
    const cell = (input as { cell?: unknown } | null)?.cell;
    if (!Number.isInteger(cell) || (cell as number) < 0 || (cell as number) > 8)
      return err('Move must be { "cell": 0-8 }');
    if (state.board[cell as number] !== null) return err(`Cell ${cell} is already taken`);
    return ok({ cell: cell as number });
  },

  applyMove(state, { cell }, player, { now }) {
    return ok(
      produce(state, (draft) => {
        draft.board[cell] = state.marks[player]!;
        draft.turn = opponentOf(state, player);
        draft.turnEndsAt = turnEnd(state.turnTimeMs, now);
      }),
    );
  },

  activePlayers(state) {
    return outcome(state) ? [] : [state.turn];
  },

  outcome,

  deadline: (state) => state.turnEndsAt,

  /** Running out of time loses the game. */
  onDeadline: (state) => ({ ...state, timedOut: state.turn, turnEndsAt: null }),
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
