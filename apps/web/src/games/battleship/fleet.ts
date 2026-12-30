import { canPlace, SHIP_NAMES, SIZE, type Fleet, type Placement } from '@gs/game-battleship';

/** Every ship, somewhere it can go. */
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
