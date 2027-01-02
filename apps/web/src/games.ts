import type { GameUi } from '#src/game-ui.ts';
import { battleshipUi } from '#src/games/battleship/index.tsx';
import { blackjackUi } from '#src/games/blackjack.tsx';
import { checkersUi } from '#src/games/checkers.tsx';
import { connectFourUi } from '#src/games/connect-four.tsx';
import { liarsDiceUi } from '#src/games/liars-dice.tsx';
import { ticTacToeUi } from '#src/games/tic-tac-toe.tsx';
import { twoThirdsUi } from '#src/games/two-thirds.tsx';
import { undercutUi } from '#src/games/undercut.tsx';

/** The one place that knows which games have a UI, by the game's `type`. Add new ones here. */
export const games: { [type: string]: GameUi | undefined } = {
  'tic-tac-toe': ticTacToeUi,
  checkers: checkersUi,
  'liars-dice': liarsDiceUi,
  battleship: battleshipUi,
  'connect-four': connectFourUi,
  blackjack: blackjackUi,
  undercut: undercutUi,
  'two-thirds': twoThirdsUi,
};
