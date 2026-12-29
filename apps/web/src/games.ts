import type { GameUi } from './game-ui.ts';

/** The one place that knows which games have a UI, by the game's `type`. Add new ones here. */
export const games: { [type: string]: GameUi | undefined } = {};
