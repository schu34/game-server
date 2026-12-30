/**
 * Checkers (English draughts): capture all of the other player's pieces, or leave them without a move.
 *
 * Men move one square diagonally forward, and capture by jumping over a piece into the empty square behind it.
 * If you can capture, you must, though you may choose which piece to take; and you must keep jumping with the same
 * piece for as long as it can. A man that reaches the far row becomes a king, which ends the move. Kings also go backward.
 *
 * It's a draw after 40 moves by each player without a capture or a man moving, since kings could otherwise go
 * round for ever. With a time limit, running out of time loses the game.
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

export const SIZE = 8;
/** How many moves in a row, counting both players', may go by without a capture or a man moving. */
export const MAX_QUIET_MOVES = 80;

export type Color = 'black' | 'red';
/** Black and red men, and in capitals, kings. */
export type Piece = 'b' | 'r' | 'B' | 'R';
/** Rows from the top, where black starts, each from left to right. Pieces only ever stand where row + column is odd. */
export type Board = (Piece | null)[][];
export type Cell = { row: number; column: number };

export type Config = {
  /** Time allowed per turn, or null for no limit. */
  turnTimeMs: number | null;
};

/** Every square the piece stands on, from where it starts to where it ends: more than two if it jumps several times. */
export type CheckersMove = { path: Cell[] };

export type CheckersState = TimedState & {
  board: Board;
  colors: { [player: PlayerId]: Color };
  /** Whose turn it is. Once the game is over, whoever would have been next. */
  turn: PlayerId;
  lastMove: CheckersMove | null;
  /** Moves since the last capture or move by a man. */
  quietMoves: number;
  turnTimeMs: number | null;
  /** The player who ran out of time, and so lost. */
  timedOut: PlayerId | null;
};

const colorOf = (piece: Piece): Color => (piece.toLowerCase() === 'b' ? 'black' : 'red');
const isKing = (piece: Piece) => piece === 'B' || piece === 'R';
/** The row where this colour's men become kings. */
const farRow = (color: Color) => (color === 'black' ? SIZE - 1 : 0);

/** The piece on a square, null if it's empty, or undefined if it's off the board. */
const at = (board: Board, { row, column }: Cell) => board[row]?.[column];

function withPieces(board: Board, changes: readonly [Cell, Piece | null][]): Board {
  const next = board.map((row) => [...row]);
  for (const [{ row, column }, piece] of changes) next[row]![column] = piece;
  return next;
}

/** The four diagonal steps, or the two forward ones for a man. */
function steps(piece: Piece): Cell[] {
  const forward = colorOf(piece) === 'black' ? 1 : -1;
  const rows = isKing(piece) ? [forward, -forward] : [forward];
  return rows.flatMap((row) => [-1, 1].map((column) => ({ row, column })));
}

const add = (cell: Cell, step: Cell, times = 1): Cell => ({
  row: cell.row + step.row * times,
  column: cell.column + step.column * times,
});

/** Every way `piece` can jump from `from` until it can't any more. `board` is without the piece itself. */
function jumps(board: Board, piece: Piece, from: Cell): Cell[][] {
  return steps(piece).flatMap((step) => {
    const over = add(from, step);
    const to = add(from, step, 2);
    const jumped = at(board, over);
    if (!jumped || colorOf(jumped) === colorOf(piece) || at(board, to) !== null) return [];
    // A man that reaches the far row stops there: it's still a man here, with nowhere forward to go.
    const further = jumps(withPieces(board, [[over, null]]), piece, to);
    return further.length > 0 ? further.map((path) => [from, ...path]) : [[from, to]];
  });
}

/** Every legal move, as a path. Only captures if there are any. */
export function legalPaths(board: Board, color: Color): Cell[][] {
  const mine = board.flatMap((cells, row) =>
    cells.flatMap((piece, column) => (piece && colorOf(piece) === color ? [{ piece, from: { row, column } }] : [])),
  );
  const captures = mine.flatMap(({ piece, from }) => jumps(withPieces(board, [[from, null]]), piece, from));
  if (captures.length > 0) return captures;
  return mine.flatMap(({ piece, from }) =>
    steps(piece)
      .map((step) => add(from, step))
      .filter((to) => at(board, to) === null)
      .map((to) => [from, to]),
  );
}

const isCapture = ([from, to]: readonly Cell[]) => Math.abs(from!.row - to!.row) === 2;

/** The board after a legal move: jumped pieces are gone, and a man that reached the far row is a king. */
export function movePiece(board: Board, path: readonly Cell[]): Board {
  const from = path[0]!;
  const to = path.at(-1)!;
  const piece = at(board, from)!;
  const crowned = to.row === farRow(colorOf(piece)) ? (piece.toUpperCase() as Piece) : piece;
  const jumped = isCapture(path)
    ? path.slice(1).map((cell, i): Cell => ({
        row: (cell.row + path[i]!.row) / 2,
        column: (cell.column + path[i]!.column) / 2,
      }))
    : [];
  // `to` comes last: a king that jumps in a circle ends where it started.
  return withPieces(board, [[from, null], ...jumped.map((cell): [Cell, null] => [cell, null]), [to, crowned]]);
}

function startingBoard(): Board {
  return Array.from({ length: SIZE }, (_, row) =>
    Array.from({ length: SIZE }, (_, column) => {
      if ((row + column) % 2 === 0) return null;
      return row < 3 ? 'b' : row >= SIZE - 3 ? 'r' : null;
    }),
  );
}

const opponentOf = (state: CheckersState, player: PlayerId) => nextPlayer(Object.keys(state.colors), player);

function outcome(state: CheckersState): Outcome | null {
  if (state.timedOut !== null) return { winners: [opponentOf(state, state.timedOut)] };
  if (legalPaths(state.board, state.colors[state.turn]!).length === 0) {
    return { winners: [opponentOf(state, state.turn)] };
  }
  return state.quietMoves >= MAX_QUIET_MOVES ? { draw: true } : null;
}

function parsePath(input: unknown): Result<Cell[]> {
  const { path } = fieldsOf(input);
  const cells = Array.isArray(path) ? Array.from(path, fieldsOf) : [];
  // The longest possible move is nine jumps.
  if (cells.length < 2 || cells.length > 10) {
    return err('Move must be { "path": [{ "row": n, "column": n }, …] }, with every square from start to end');
  }
  const parsed: Cell[] = [];
  for (const { row, column } of cells) {
    if (!isIntegerInRange(row, 0, SIZE - 1) || !isIntegerInRange(column, 0, SIZE - 1)) {
      return err(`row and column must be integers from 0 to ${SIZE - 1}`);
    }
    parsed.push({ row, column });
  }
  return ok(parsed);
}

/** Do these paths visit the same squares, for as long as `path` lasts? */
const startsWith = (longer: readonly Cell[], path: readonly Cell[]) =>
  path.every((cell, i) => longer[i]?.row === cell.row && longer[i].column === cell.column);

export const checkers = defineTurnBasedGame<CheckersState, CheckersMove, Config>({
  type: 'checkers',
  minPlayers: 2,
  maxPlayers: 2,

  parseConfig(input): Result<Config> {
    const options = parseOptions(input, { turnTimeMs: null });
    if (!options.ok) return options;
    const { turnTimeMs } = options.value;
    return isValidTimeLimit(turnTimeMs) ? ok({ turnTimeMs }) : err('turnTimeMs must be a positive integer or null');
  },

  setup({ players, config }) {
    const [black, red] = players as [PlayerId, PlayerId];
    return {
      board: startingBoard(),
      colors: { [black]: 'black', [red]: 'red' },
      turn: black,
      lastMove: null,
      quietMoves: 0,
      turnTimeMs: config.turnTimeMs,
      turnEndsAt: null,
      timedOut: null,
    };
  },

  parseMove(input, state, player): Result<CheckersMove> {
    const path = parsePath(input);
    if (!path.ok) return path;
    const legal = legalPaths(state.board, state.colors[player]!);
    const match = legal.find((option) => startsWith(option, path.value));
    if (match) {
      return match.length === path.value.length
        ? ok({ path: path.value })
        : err('That piece can keep jumping, so it must: send the whole path');
    }
    return err(isCapture(legal[0]!) ? 'You must make one of the available captures' : 'That piece cannot move there');
  },

  legalMoves: ({ board, colors }, player) => legalPaths(board, colors[player]!).map((path): CheckersMove => ({ path })),

  applyMove(state, move, player) {
    const { path } = move;
    const quiet = isKing(at(state.board, path[0]!)!) && !isCapture(path);
    return ok({
      ...state,
      board: movePiece(state.board, path),
      turn: opponentOf(state, player),
      lastMove: move,
      quietMoves: quiet ? state.quietMoves + 1 : 0,
    });
  },

  turn: (state) => state.turn,
  outcome,

  turnTimer: {
    limitMs: (state) => state.turnTimeMs,
    onTimeout: (state, player) => ({ ...state, timedOut: player }),
  },
});
