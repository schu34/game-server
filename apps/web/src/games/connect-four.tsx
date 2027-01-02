import { ROWS, type ConnectFourMove, type ConnectFourState } from '@gs/game-connect-four';
import { BoardGrid } from '#src/BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import '#src/games/connect-four.css';

function Board({ view, canMove, move }: BoardProps<ConnectFourState, ConnectFourMove>) {
  const { columns, lastMove } = view.state;
  const legalMoves = canMove ? (view.legalMoves ?? []) : [];
  return (
    <>
      <BoardGrid
        label="Board"
        rows={ROWS}
        columns={columns.length}
        className="connect-four"
        square={(row, column) => {
          const height = ROWS - 1 - row; // columns go from the bottom up
          const disc = columns[column]![height];
          const last = lastMove?.column === column && height === columns[column]!.length - 1;
          const legal = legalMoves.find((option) => option.column === column);
          return {
            label: `${disc ?? 'empty'}${last ? ', last move' : ''}`,
            content: <span className={`disc ${disc ?? ''} ${last ? 'last' : ''}`} />,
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
