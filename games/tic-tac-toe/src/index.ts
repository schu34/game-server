/**
 * Tic-tac-toe for two players, on a 3 by 3 board. The first to join plays X and goes first.
 *
 * - A move is `{ "cell": 0-8 }`, counted along the rows from the top left. The cell must be empty.
 * - Three in a row, column or diagonal wins. A full board without one is a draw.
 * - `{ "resign": true }` loses the game. Either player can do it, whoever's turn it is.
 * - With `playerTimeMs` set, each player has that long for all their moves together, like on a chess clock: it only runs
 *   down on their turn, and running out loses the game. By default there is no limit.
 *
 * It's more than tic-tac-toe needs: it's here to try out a game with a total clock and a move made out of turn.
 */
import { produce } from 'immer';
import {
  defineGame,
  defineOptions,
  err,
  fieldsOf,
  isIntegerInRange,
  nextPlayer,
  notYourTurn,
  ok,
  type ConfigOf,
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
  /**
   * How long each player had left at the start of this turn, or null for no limit. `turnEndsAt` says when whoever's turn
   * it is will run out.
   */
  timeLeftMs: { [player: PlayerId]: number } | null;
  /** Who lost without the board deciding it, and how. */
  forfeit: { player: PlayerId; reason: 'resigned' | 'timedOut' } | null;
};

const { options, parseConfig } = defineOptions({
  playerTimeMs: { type: 'timeLimit', label: 'Time per player' },
});
export type TicTacToeConfig = ConfigOf<typeof options>;

export type TicTacToeMove = { cell: number } | { resign: true };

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

function outcome(state: TicTacToeState): Outcome | null {
  if (state.forfeit) return { winners: [opponentOf(state, state.forfeit.player)] };
  const mark = winningMark(state.board);
  if (mark) {
    const winner = Object.keys(state.marks).find((player) => state.marks[player] === mark)!;
    return { winners: [winner] };
  }
  return state.board.every((cell) => cell !== null) ? { draw: true } : null;
}

/** The time that each player has left, once the turn that is ending has been taken off. */
function timeLeftAt(now: number, { timeLeftMs, turn, turnEndsAt }: TicTacToeState): TicTacToeState['timeLeftMs'] {
  return timeLeftMs && turnEndsAt !== null ? { ...timeLeftMs, [turn]: turnEndsAt - now } : timeLeftMs;
}

export const ticTacToe = defineGame<TicTacToeState, TicTacToeMove, TicTacToeConfig>({
  type: 'tic-tac-toe',
  minPlayers: 2,
  maxPlayers: 2,
  options,
  parseConfig,

  setup({ players, config: { playerTimeMs } }) {
    const [x, o] = players as [PlayerId, PlayerId];
    return {
      board: Array<Cell>(9).fill(null),
      marks: { [x]: 'X', [o]: 'O' },
      turn: x,
      timeLeftMs: playerTimeMs === null ? null : { [x]: playerTimeMs, [o]: playerTimeMs },
      turnEndsAt: null,
      forfeit: null,
    };
  },

  parseMove(input, state, player): Result<TicTacToeMove> {
    const { cell, resign } = fieldsOf(input);
    if (resign === true) return ok({ resign });
    if (player !== state.turn) return notYourTurn();
    if (!isIntegerInRange(cell, 0, 8)) return err('Move must be { "cell": 0-8 } or { "resign": true }');
    if (state.board[cell] !== null) return err(`Cell ${cell} is already taken`);
    return ok({ cell });
  },

  legalMoves({ board, turn }, player): TicTacToeMove[] {
    const cells = player === turn ? board.flatMap((mark, cell) => (mark === null ? [{ cell }] : [])) : [];
    return [...cells, { resign: true }];
  },

  applyMove(state, move, player, { now }) {
    return ok(
      produce(state, (draft) => {
        draft.timeLeftMs = timeLeftAt(now, state);
        if ('resign' in move) {
          draft.forfeit = { player, reason: 'resigned' };
          return;
        }
        draft.board[move.cell] = state.marks[player]!;
        draft.turn = opponentOf(state, player);
      }),
    );
  },

  activePlayers: (state) => (outcome(state) ? [] : [state.turn]),

  /** The number of turns taken. */
  phase: ({ board }) => board.filter((mark) => mark !== null).length,

  outcome,

  /** Each turn may take all the time that the player has left. That makes it a total clock. */
  phaseTimer: {
    limitMs: ({ timeLeftMs, turn }) => timeLeftMs && timeLeftMs[turn]!,
    onTimeout: (state, _missing, { now }) => ({
      ...state,
      timeLeftMs: timeLeftAt(Math.min(now, state.turnEndsAt!), state), // the server may be late
      forfeit: { player: state.turn, reason: 'timedOut' },
    }),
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
