/** Sentences about a game that are the same whatever the game is. */
import type { GameTypeInfo, GameView, PlayerId } from '@gs/sdk';

const list = new Intl.ListFormat('en');

/** The player's name, or "You". */
export function nameOf(view: GameView, player: PlayerId): string {
  if (player === view.you) return 'You';
  return view.players.find(({ id }) => id === player)?.name ?? player;
}

/** "You, Ada and Bob", with the viewer first. */
function names(view: GameView, players: readonly PlayerId[]): string {
  const youFirst = [...players].sort((a, b) => Number(b === view.you) - Number(a === view.you));
  return list.format(youFirst.map((player) => nameOf(view, player)));
}

function lobbyStatus({ players }: GameView, type: GameTypeInfo | undefined): string {
  if (!type) return 'Waiting for players.';
  const missing = type.minPlayers - players.length;
  if (missing > 0) return `Waiting for ${missing} more player${missing === 1 ? '' : 's'}.`;
  return `Ready to start, with room for ${type.maxPlayers - players.length} more.`;
}

/** "9 s left" or "4:05 left". */
export function timeLeftText(seconds: number): string {
  if (seconds < 60) return `${seconds} s left`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left`;
}

/** What is happening in the game now, or how it ended. `timedOut` has whoever ended it by running out of time. */
export function statusOf(view: GameView, type?: GameTypeInfo, timedOut: readonly PlayerId[] = []): string {
  if (view.status === 'lobby') return lobbyStatus(view, type);
  if (view.outcome === null) {
    if (view.you !== null && view.activePlayers.includes(view.you)) return 'Your turn.';
    return `Waiting for ${names(view, view.activePlayers)}.`;
  }
  const why = timedOut.length > 0 ? `${names(view, timedOut)} ran out of time. ` : '';
  if ('draw' in view.outcome) return `${why}It’s a draw.`;
  const { winners } = view.outcome;
  if (view.you !== null && winners.includes(view.you)) return `${why}${names(view, winners)} win!`;
  return `${why}${names(view, winners)} ${winners.length === 1 ? 'wins' : 'win'}.`;
}
