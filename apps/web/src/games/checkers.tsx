import { usePhaseState } from '@gs/react';
import type { Cell, CheckersMove, CheckersState, Piece } from '@gs/game-checkers';
import { BoardGrid } from '#src/BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/checkers.css';

const PIECE_NAMES: { [piece in Piece]: string } = { b: 'black man', r: 'red man', B: 'black king', R: 'red king' };

const sameCell = (a: Cell | undefined, b: Cell) => a?.row === b.row && a.column === b.column;

function Board({ view, canMove, move }: BoardProps<CheckersState, CheckersMove>) {
  const { board, colors, lastMove } = view.state;
  /** The squares chosen so far for this move, starting with the piece's own. */
  const [path, setPath] = usePhaseState<readonly Cell[]>(view.phase, []);
  const legalMoves = canMove ? (view.legalMoves ?? []) : [];
  const possible = legalMoves.filter((option) => path.every((cell, i) => sameCell(option.path[i], cell)));

  function choose(cell: Cell) {
    const next = [...path, cell];
    const complete = possible.find(
      (option) => option.path.length === next.length && sameCell(option.path.at(-1), cell),
    );
    if (complete) move(complete);
    else setPath(next);
  }

  function onClick(cell: Cell): (() => void) | undefined {
    if (path.length > 0 && possible.some((option) => sameCell(option.path[path.length], cell))) {
      return () => choose(cell);
    }
    if (sameCell(path[0], cell)) return () => setPath([]);
    if (legalMoves.some((option) => sameCell(option.path[0], cell))) return () => setPath([cell]);
    return undefined;
  }

  // Everyone sees their own side at the bottom. Black starts at the top.
  const size = board.length;
  const flipped = view.you !== null && colors[view.you] === 'black';
  const at = (index: number) => (flipped ? size - 1 - index : index);

  return (
    <>
      <BoardGrid
        label="Board"
        rows={size}
        columns={size}
        className="checkers"
        square={(displayRow, displayColumn) => {
          const cell = { row: at(displayRow), column: at(displayColumn) };
          const piece = board[cell.row]![cell.column] ?? null;
          const chosen = path.some((other) => sameCell(other, cell));
          const moved = lastMove?.path.some((other) => sameCell(other, cell));
          const action = onClick(cell);
          return {
            label: `${piece ? PIECE_NAMES[piece] : 'empty'}${moved ? ', last move' : ''}${chosen ? ', chosen' : ''}${action ? ', available' : ''}`,
            content: piece && (
              <span className={`piece ${piece.toLowerCase() === 'b' ? 'black' : 'red'}`}>
                {piece === piece.toUpperCase() && '♛'}
              </span>
            ),
            className: [
              (cell.row + cell.column) % 2 === 1 ? 'dark' : 'light',
              moved ? 'moved' : '',
              chosen ? 'chosen' : '',
              action ? 'available' : '',
            ].join(' '),
            onClick: action,
          };
        }}
      />
      {canMove && (
        <p className="muted">
          {path.length === 0
            ? 'Choose one of the marked pieces.'
            : path.length === 1
              ? 'Choose where it goes.'
              : 'It can keep jumping, so it must: choose the next square.'}
        </p>
      )}
    </>
  );
}

export const checkersUi = defineGameUi<CheckersState, CheckersMove>({
  title: 'Checkers',
  summary:
    'Capture all of the other player’s pieces, or leave them without a move. If you can capture, you must. Whoever creates the game plays black and goes first.',
  Board,
  playerNote: (state, player) => state.colors[player],
  timedOut: ({ timedOut }) => (timedOut === null ? [] : [timedOut]),
});
