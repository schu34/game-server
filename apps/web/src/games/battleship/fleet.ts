/**
 * Help with placing ships: which squares to offer, and a random fleet. The server still checks the fleet that is sent.
 */
import { cellsOf, SHIPS, SIZE, type Cell, type Fleet, type Placement, type Ship } from '@gs/game-battleship';

export const SHIP_NAMES = Object.keys(SHIPS) as Ship[];

export const sameCell = (a: Cell, b: Cell) => a.row === b.row && a.column === b.column;

/** The ship on a square, if any. */
export const shipAt = (fleet: Partial<Fleet>, cell: Cell): Ship | undefined =>
  SHIP_NAMES.find((ship) => fleet[ship] && cellsOf(ship, fleet[ship]).some((other) => sameCell(other, cell)));

/** Is this place on the board, and clear of the other ships? */
export function canPlace(fleet: Partial<Fleet>, ship: Ship, placement: Placement): boolean {
  const others = { ...fleet, [ship]: undefined };
  return cellsOf(ship, placement).every((cell) => cell.row < SIZE && cell.column < SIZE && !shipAt(others, cell));
}

export function randomFleet(): Fleet {
  const below = (limit: number) => Math.floor(Math.random() * limit);
  const fleet: Partial<Fleet> = {};
  for (const ship of SHIP_NAMES) {
    let placement: Placement;
    do {
      placement = { row: below(SIZE), column: below(SIZE), direction: below(2) === 0 ? 'across' : 'down' };
    } while (!canPlace(fleet, ship, placement));
    fleet[ship] = placement;
  }
  return fleet as Fleet;
}
