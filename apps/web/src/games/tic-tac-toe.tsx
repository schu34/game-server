import type { TicTacToeMove, TicTacToeState } from '@gs/game-tic-tac-toe';
import { BoardGrid } from '../BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '../game-ui.ts';
import './tic-tac-toe.css';

function Board({ view, canMove, move }: BoardProps<TicTacToeState, TicTacToeMove>) {
  const legalMoves = canMove ? (view.legalMoves ?? []) : [];
  return (
    <BoardGrid
      label="Board"
      rows={3}
      columns={3}
      className="tic-tac-toe"
      square={(row, column) => {
        const cell = row * 3 + column;
        const mark = view.state.board[cell] ?? null;
        const legal = legalMoves.find((option) => option.cell === cell);
        return { label: mark ?? 'empty', content: mark, onClick: legal && (() => move(legal)) };
      }}
    />
  );
}

export const ticTacToeUi = defineGameUi<TicTacToeState, TicTacToeMove>({
  title: 'Tic-tac-toe',
  summary: 'Get three in a row. Whoever creates the game plays X and goes first.',
  Board,
  playerNote: (state, player) => state.marks[player],
  timedOut: ({ timedOut }) => (timedOut === null ? [] : [timedOut]),
});
