import type { Outcome, PlayerId } from './index.ts';

/**
 * The outcome when `losers` have lost the game for everyone: by running out of time, resigning, or having no move left.
 * All the other players win, or it's a draw if there are none. Null if nobody has lost, so the game can go on to check
 * the other ways it might end: `othersWin(players, state.timedOut) ?? …`
 */
export function othersWin(players: readonly PlayerId[], losers: PlayerId | readonly PlayerId[] | null): Outcome | null {
  const lost = losers === null ? [] : typeof losers === 'string' ? [losers] : losers;
  if (lost.length === 0) return null;
  const stranger = lost.find((player) => !players.includes(player));
  if (stranger !== undefined) throw new Error(`${stranger} is not one of the players`);
  const winners = players.filter((player) => !lost.includes(player));
  return winners.length > 0 ? { winners } : { draw: true };
}
