/**
 * Battleship: place your ships in secret, then take turns firing at the other player's.
 *
 * Both players place their five ships at the same time, on a board of their own. Then they take turns to fire one
 * shot at the other's board, and are told whether it hit, and which ship it sank if it did. The first to sink every
 * ship wins. With a time limit, running out of time loses the game, or draws it if neither player has placed their ships.
 *
 * Until the game is over, a view contains only the viewer's own ships. See `view`.
 */
import {
  defineGame,
  err,
  fieldsOf,
  isIntegerInRange,
  isValidTimeLimit,
  nextPlayer,
  notYourTurn,
  ok,
  parseOptions,
  type Outcome,
  type PlayerId,
  type Result,
  type TimedState,
} from '@gs/sdk';

export const SIZE = 10;

/** Every ship and its length. */
export const SHIPS = { carrier: 5, battleship: 4, cruiser: 3, submarine: 3, destroyer: 2 } as const;
export type Ship = keyof typeof SHIPS;
const SHIP_NAMES = Object.keys(SHIPS) as Ship[];

/** Rows and columns are numbered from 0, at the top left. */
export type Cell = { row: number; column: number };
/** Where a ship is: its top or left end, and which way it goes from there. */
export type Placement = Cell & { direction: 'across' | 'down' };
export type Fleet = { [ship in Ship]: Placement };

export type Config = {
  /** Time allowed to place the ships, and then for each shot. Null for no limit. */
  turnTimeMs: number | null;
};

/** Place your whole fleet, or fire at a cell of the other player's board. */
export type BattleshipMove = { ships: Fleet } | { fire: Cell };

export type BattleshipState = TimedState & {
  /** Players in turn order. */
  order: PlayerId[];
  /** Secret: each player's ships, once they have placed them. */
  fleets: { [player: PlayerId]: Fleet };
  /** The shots each player has fired, in order. */
  shots: { [player: PlayerId]: Cell[] };
  /** Who fires next. Nobody can until both fleets are placed. */
  turn: PlayerId;
  turnTimeMs: number | null;
  /** Players who ran out of time. */
  timedOut: PlayerId[];
};

export type VisibleShot = Cell & { hit: boolean };

export type BattleshipView = {
  stage: 'placing' | 'firing' | 'finished';
  order: PlayerId[];
  /** Who has placed their ships. */
  placed: PlayerId[];
  /** Each player's ships: only your own until the game is over, and null for the rest. */
  fleets: { [player: PlayerId]: Fleet | null };
  /** The shots each player has fired at the other. */
  shots: { [player: PlayerId]: VisibleShot[] };
  /** The ships each player has lost. */
  sunk: { [player: PlayerId]: Ship[] };
  /** Who fires next, or null if nobody can. */
  turn: PlayerId | null;
  turnTimeMs: number | null;
  timedOut: PlayerId[];
};

const sameCell = (a: Cell, b: Cell) => a.row === b.row && a.column === b.column;

/** The cells a ship covers, some of which may be off the board. */
export function cellsOf(ship: Ship, { row, column, direction }: Placement): Cell[] {
  return Array.from({ length: SHIPS[ship] }, (_, i) =>
    direction === 'across' ? { row, column: column + i } : { row: row + i, column },
  );
}

const isHit = (fleet: Fleet, shot: Cell) =>
  SHIP_NAMES.some((ship) => cellsOf(ship, fleet[ship]).some((cell) => sameCell(cell, shot)));

const sunkShips = (fleet: Fleet, shots: readonly Cell[]) =>
  SHIP_NAMES.filter((ship) => cellsOf(ship, fleet[ship]).every((cell) => shots.some((shot) => sameCell(cell, shot))));

const opponentOf = (state: BattleshipState, player: PlayerId) => nextPlayer(state.order, player);

/** The ships this player has lost. */
function lostShips(state: BattleshipState, player: PlayerId): Ship[] {
  const fleet = state.fleets[player];
  return fleet ? sunkShips(fleet, state.shots[opponentOf(state, player)]!) : [];
}

const unplaced = (state: BattleshipState) => state.order.filter((player) => !(player in state.fleets));

function outcome(state: BattleshipState): Outcome | null {
  if (state.timedOut.length === state.order.length) return { draw: true };
  const losers = state.order.filter(
    (player) => state.timedOut.includes(player) || lostShips(state, player).length === SHIP_NAMES.length,
  );
  return losers.length > 0 ? { winners: state.order.filter((player) => !losers.includes(player)) } : null;
}

/** Who the game is waiting for: everyone still placing their ships, then whoever's turn it is to fire. */
function activePlayers(state: BattleshipState): PlayerId[] {
  if (outcome(state)) return [];
  const placing = unplaced(state);
  return placing.length > 0 ? placing : [state.turn];
}

function parseCell(input: unknown): Result<Cell> {
  const { row, column } = fieldsOf(input);
  if (!isIntegerInRange(row, 0, SIZE - 1) || !isIntegerInRange(column, 0, SIZE - 1)) {
    return err(`row and column must be integers from 0 to ${SIZE - 1}`);
  }
  return ok({ row, column });
}

function parsePlacement(ship: Ship, input: unknown): Result<Placement> {
  const cell = parseCell(input);
  if (!cell.ok) return err(`${ship}: ${cell.error}`);
  const { direction } = fieldsOf(input);
  if (direction !== 'across' && direction !== 'down') return err(`${ship}: direction must be "across" or "down"`);
  const placement: Placement = { ...cell.value, direction };
  const end = cellsOf(ship, placement).at(-1)!;
  if (end.row >= SIZE || end.column >= SIZE) return err(`${ship}: doesn't fit on the board there`);
  return ok(placement);
}

function parseFleet(input: unknown): Result<Fleet> {
  const ships = fieldsOf(input);
  const fleet: Partial<Fleet> = {};
  const taken: Cell[] = [];
  for (const ship of SHIP_NAMES) {
    const placement = parsePlacement(ship, ships[ship]);
    if (!placement.ok) return placement;
    const cells = cellsOf(ship, placement.value);
    if (cells.some((cell) => taken.some((other) => sameCell(cell, other))))
      return err(`${ship}: overlaps another ship`);
    taken.push(...cells);
    fleet[ship] = placement.value;
  }
  return ok(fleet as Fleet);
}

/** Builds the view field by field, so a new state field stays secret until someone adds it here. */
function view(state: BattleshipState, viewer: PlayerId | null): BattleshipView {
  const over = outcome(state) !== null;
  const placing = unplaced(state).length > 0;
  const perPlayer = <T>(value: (player: PlayerId) => T) =>
    Object.fromEntries(state.order.map((player) => [player, value(player)]));
  return {
    stage: over ? 'finished' : placing ? 'placing' : 'firing',
    order: state.order,
    placed: state.order.filter((player) => player in state.fleets),
    fleets: perPlayer((player) => (over || player === viewer ? (state.fleets[player] ?? null) : null)),
    shots: perPlayer((player) =>
      state.shots[player]!.map((shot) => ({ ...shot, hit: isHit(state.fleets[opponentOf(state, player)]!, shot) })),
    ),
    sunk: perPlayer((player) => lostShips(state, player)),
    turn: over || placing ? null : state.turn,
    turnTimeMs: state.turnTimeMs,
    timedOut: state.timedOut,
  };
}

export const battleship = defineGame<BattleshipState, BattleshipMove, Config>({
  type: 'battleship',
  minPlayers: 2,
  maxPlayers: 2,

  parseConfig(input): Result<Config> {
    const options = parseOptions(input, { turnTimeMs: null });
    if (!options.ok) return options;
    const { turnTimeMs } = options.value;
    if (!isValidTimeLimit(turnTimeMs)) {
      return err('turnTimeMs must be a positive integer or null');
    }
    return ok({ turnTimeMs });
  },

  setup({ players, config }) {
    return {
      order: players,
      fleets: {},
      shots: Object.fromEntries(players.map((player) => [player, []])),
      turn: players[0]!,
      turnTimeMs: config.turnTimeMs,
      turnEndsAt: null,
      timedOut: [],
    };
  },

  parseMove(input, state, player): Result<BattleshipMove> {
    const placing = unplaced(state).length > 0;
    if (!activePlayers(state).includes(player)) {
      return notYourTurn(placing ? 'You have already placed your ships' : undefined);
    }
    const { ships, fire } = fieldsOf(input);
    if (placing) {
      if (ships === undefined) return err('Place your ships first: { "ships": { "carrier": …, … } }');
      const fleet = parseFleet(ships);
      return fleet.ok ? ok({ ships: fleet.value }) : fleet;
    }
    if (fire === undefined) return err('Move must be { "fire": { "row": n, "column": n } }');
    const cell = parseCell(fire);
    if (!cell.ok) return cell;
    if (state.shots[player]!.some((shot) => sameCell(shot, cell.value))) return err('You have already fired there');
    return ok({ fire: cell.value });
  },

  applyMove(state, move, player) {
    if ('ships' in move) return ok({ ...state, fleets: { ...state.fleets, [player]: move.ships } });
    const shots = { ...state.shots, [player]: [...state.shots[player]!, move.fire] };
    return ok({ ...state, shots, turn: opponentOf(state, player) });
  },

  activePlayers,

  // Placing is one phase, so that players doing it at the same time don't conflict, and share one
  // time limit. Then each shot is its own.
  phase: (state) => (unplaced(state).length > 0 ? 0 : 1 + Object.values(state.shots).flat().length),

  outcome,
  phaseTimer: {
    limitMs: (state) => state.turnTimeMs,
    onTimeout: (state, missing) => ({ ...state, timedOut: missing }),
  },
  view,
});
