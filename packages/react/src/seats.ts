/**
 * Seats: the keys of players who joined from this browser, saved so that they can come back.
 *
 * Tabs share `localStorage`, which keeps every seat taken in a game from this browser. Which of them a tab is using
 * is kept in its own `sessionStorage`, so two tabs can play against each other, and each keeps its place on a reload.
 * A new tab starts without a seat, and can go back to a saved one.
 */
import type { Seat } from '@gs/client';

/** A seat, with the name it was taken under so that a person can recognise it. */
export type SavedSeat = Seat & { name: string };

const seatsKey = (gameId: string) => `gs:seats:${gameId}`;
const tabKey = (gameId: string) => `gs:tab-seat:${gameId}`;

// Storage can be unavailable (private mode, blocked). A seat then lasts until the page reloads.
function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function write(storage: () => Storage, key: string, value: string): void {
  try {
    storage().setItem(key, value);
  } catch {
    // Not saved.
  }
}

/** Every seat taken in this game from this browser, in the order they were taken. */
export function savedSeats(gameId: string): SavedSeat[] {
  try {
    return JSON.parse(read(() => localStorage, seatsKey(gameId)) ?? '[]') as SavedSeat[];
  } catch {
    return [];
  }
}

/** The seat this tab is using, or null if it's only watching. */
export function tabSeat(gameId: string): SavedSeat | null {
  const playerId = read(() => sessionStorage, tabKey(gameId));
  return savedSeats(gameId).find((seat) => seat.playerId === playerId) ?? null;
}

/** Make this the seat that this tab is using. */
export function chooseSeat(gameId: string, playerId: string): void {
  write(() => sessionStorage, tabKey(gameId), playerId);
}

/** Save a seat that was just taken in this tab, and use it. */
export function addSeat(gameId: string, seat: SavedSeat): void {
  write(() => localStorage, seatsKey(gameId), JSON.stringify([...savedSeats(gameId), seat]));
  chooseSeat(gameId, seat.playerId);
}
