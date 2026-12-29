import { ROWS, type ConnectFourMove, type ConnectFourState } from '@gs/game-connect-four';
import { BoardGrid } from '../BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '../game-ui.ts';
import './connect-four.css';

function Board({ view, canMove, move }: BoardProps<ConnectFourState, ConnectFourMove>) {
  const { columns } = view.state;
  const legalMoves = canMove ? (view.legalMoves ?? []) : [];
  return (
    <>
      <BoardGrid
        label="Board"
        rows={ROWS}
        columns={columns.length}
        className="connect-four"
        square={(row, column) => {
          const disc = columns[column]![ROWS - 1 - row]; // columns go from the bottom up
          const legal = legalMoves.find((option) => option.column === column);
          return {
            label: disc ?? 'empty',
            content: <span className={`disc ${disc ?? ''}`} />,
            onClick: legal && (() => move(legal)),
          };
        }}
      />
      {canMove && <p className="muted">Choose any square in a column to drop a disc there.</p>}
    </>
  );
}

export const connectFourUi = defineGameUi<ConnectFourState, ConnectFourMove>({
  title: 'Connect 4',
  summary: 'Drop discs into the columns, and get four in a row in any direction. Whoever creates the game goes first.',
  Board,
  playerNote: (state, player) => state.discs[player],
  timedOut: ({ timedOut }) => (timedOut === null ? [] : [timedOut]),
});
