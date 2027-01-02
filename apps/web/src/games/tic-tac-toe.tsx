import type { TicTacToeMove, TicTacToeState } from '@gs/game-tic-tac-toe';
import { BoardGrid } from '#src/BoardGrid.tsx';
import { defineGameUi, type BoardProps } from '#src/game-ui.ts';
import { timeLeftText } from '#src/status.ts';
import '#src/games/tic-tac-toe.css';

function Board({ view, move, nameOf }: BoardProps<TicTacToeState, TicTacToeMove>) {
  const { board, forfeit } = view.state;
  // Only resigning is there when it isn't the player's turn.
  const legalMoves = view.legalMoves ?? [];
  const resign = legalMoves.find((option) => 'resign' in option);
  return (
    <>
      <BoardGrid
        label="Board"
        rows={3}
        columns={3}
        className="tic-tac-toe"
        square={(row, column) => {
          const cell = row * 3 + column;
          const mark = board[cell] ?? null;
          const legal = legalMoves.find((option) => 'cell' in option && option.cell === cell);
          return { label: mark ?? 'empty', content: mark, onClick: legal && (() => move(legal)) };
        }}
      />
      {resign && (
        <div className="buttons">
          <button type="button" onClick={() => move(resign)}>
            Resign
          </button>
        </div>
      )}
      {forfeit?.reason === 'resigned' && <p>{nameOf(forfeit.player)} resigned.</p>}
    </>
  );
}

export const ticTacToeUi = defineGameUi<TicTacToeState, TicTacToeMove>({
  title: 'Tic-tac-toe',
  summary: 'Get three in a row. Whoever creates the game plays X and goes first.',
  Board,
  playerNote({ marks, timeLeftMs, turn, turnEndsAt }, player) {
    // The app already counts down for whoever's turn it is.
    if (!timeLeftMs || (turnEndsAt !== null && player === turn)) return marks[player];
    return `${marks[player]}, ${timeLeftText(Math.ceil(timeLeftMs[player]! / 1000))}`;
  },
  timedOut: ({ forfeit }) => (forfeit?.reason === 'timedOut' ? [forfeit.player] : []),
});
