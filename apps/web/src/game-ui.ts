/** What the app needs to know about a game to show it. Each game in `games/` has one of these. */
import type { ComponentType, ReactNode } from 'react';
import type { Json, PlayerId, StartedGameView } from '@gs/sdk';

/**
 * `TState` is what the game's `view` returns, and `TMove` what a client sends: see `@gs/client`.
 */
export type BoardProps<TState extends Json, TMove extends Json> = {
  view: StartedGameView<TState, TMove>;
  /** Is the game waiting for this player? Stays true while their move is on its way. Never true for a spectator. */
  canMove: boolean;
  /**
   * Send a move chosen from this `view`. The app says that it's being sent, ignores any other move until that's over,
   * and shows the error if it's refused.
   */
  move(move: TMove): void;
  /** A player's name, or "You". */
  nameOf(player: PlayerId): string;
};

export type GameUi<TState extends Json = Json, TMove extends Json = Json> = {
  title: string;
  /** One or two sentences for someone choosing a game. */
  summary: string;
  /** Everything about a started game that isn't the same for all of them. Also shown once it's over, and to spectators. */
  Board: ComponentType<BoardProps<TState, TMove>>;
  /** Shown beside a player's name, such as their score or colour. */
  playerNote?(state: TState, player: PlayerId): ReactNode;
  /** Who ran out of time, if that ended the game. */
  timedOut?(state: TState): readonly PlayerId[];
};

/**
 * Checks a UI against its game's types, then forgets them so that the app can keep every UI in one list. The app only
 * gives a UI the views of its own game.
 */
export function defineGameUi<TState extends Json, TMove extends Json>(ui: GameUi<TState, TMove>): GameUi {
  return ui as unknown as GameUi;
}
