import type { GameUi } from './game-ui.ts';
import { battleshipUi } from './games/battleship/index.tsx';
import { blackjackUi } from './games/blackjack.tsx';
import { checkersUi } from './games/checkers.tsx';
import { connectFourUi } from './games/connect-four.tsx';
import { liarsDiceUi } from './games/liars-dice.tsx';
import { ticTacToeUi } from './games/tic-tac-toe.tsx';
import { twoThirdsUi } from './games/two-thirds.tsx';
import { undercutUi } from './games/undercut.tsx';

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
