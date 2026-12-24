import type { Json, Outcome, PlayerId } from '@gs/sdk';

export type PlayerRecord = {
  readonly id: PlayerId;
  readonly name: string;
  /** sha256 of the player's key. The key itself is never stored. */
  readonly keyHash: string;
};

export type MoveRecord = {
  /** 'move' = a player's move; 'deadline' = the server ran the game's onDeadline. */
  readonly kind: 'move' | 'deadline';
  readonly player: PlayerId | null;
  /** The move as the game's `parseMove` returned it, not as the client sent it. Null for a deadline. */
  readonly move: Json;
  /** Game version after this move was applied. */
  readonly version: number;
  readonly at: string;
};

/**
 * Fields shared by every game record. A full record is the serializable record of one game. This is what a GameStore persists.
 * It contains secrets (key hashes, moves, unredacted state) and must never
 * be sent to clients directly — use GameManager views instead.
 *
 * Read-only all the way down: to change a game, build a new record.
 */
type GameRecordBase = {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly config: Json;
  readonly seed: string;
  readonly players: readonly PlayerRecord[];
  readonly outcome: Outcome | null;
  /**
   * When the game next needs the server to act (epoch ms), or null. The manager sets it from the game's
   * `deadline(state)` on every change. This saved value is what counts; timers only make the server prompt.
   */
  readonly deadline: number | null;
  /** Internal log of the latest moves (at most 1,000), for debugging. Never exposed via the API. */
  readonly moves: readonly MoveRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
};

/** A game waiting for players. No state until it starts. */
export type LobbyRecord = GameRecordBase & { readonly status: 'lobby' };

/** A game that has started: `state` is the game's full, unredacted state. */
export type StartedRecord = GameRecordBase & { readonly status: 'active' | 'finished'; readonly state: Json };

export type GameRecord = LobbyRecord | StartedRecord;
