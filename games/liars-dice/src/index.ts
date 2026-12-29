/**
 * Liar's Dice: bluff about dice that only you can see.
 *
 * Each round, everyone rolls their dice in secret. In turn, players bid on how many dice of one face
 * there are on the whole table, such as "four 5s". Each bid must beat the last: more dice of any face, or
 * the same number of a higher face. Ones are wild and count as every face, unless the config says otherwise.
 *
 * Instead of bidding, a player can call the last bidder a liar. Every die is then revealed. If the bid
 * was true, the caller loses a die; if not, the bidder does. The loser starts the next round, or the next player
 * if the loser is out. A player with no dice left is out, and the last player with dice wins.
 *
 * A player who runs out of time calls the last bidder a liar, or makes the lowest bid if there is no bid yet.
 *
 * A view contains only the viewer's own dice, and never the seed. See `view`.
 */
import { produce } from 'immer';
import {
  defineTurnBasedGame,
  err,
  fieldsOf,
  isIntegerInRange,
  isValidTimeLimit,
  nextPlayer,
  ok,
  parseOptions,
  type PlayerId,
  type Result,
  type TimedState,
} from '@gs/sdk';
import { seededRandom } from '@gs/sdk/random';

export const FACES = 6;
export const MAX_DICE = 10;

export type Config = {
  /** How many dice each player starts with. */
  dice: number;
  /** Do ones count as every face? */
  onesWild: boolean;
  /** Time allowed per turn, or null for no limit. */
  turnTimeMs: number | null;
};

export type LiarsDiceMove = { action: 'bid'; quantity: number; face: number } | { action: 'liar' };

export type Bid = { player: PlayerId; quantity: number; face: number };
export type Dice = { [player: PlayerId]: number[] };

export type RoundResult = {
  round: number;
  bids: Bid[];
  /** Who called the last bidder a liar. */
  caller: PlayerId;
  /** Everyone's dice, revealed by the call. */
  dice: Dice;
  /** How many dice matched the last bid. */
  count: number;
  /** Who lost a die. */
  loser: PlayerId;
};

export type LiarsDiceState = TimedState & {
  /** Secret: every later roll comes from it. */
  seed: string;
  onesWild: boolean;
  turnTimeMs: number | null;
  /** 1-based. Stays at the last round once the game is over. */
  round: number;
  /** Players in turn order, including those who are out. */
  order: PlayerId[];
  diceLeft: { [player: PlayerId]: number };
  /** Secret: this round's dice. Empty once the game is over. */
  dice: Dice;
  /** This round's bids, latest last. */
  bids: Bid[];
  /** Whose turn it is, or null once the game is over. */
  turn: PlayerId | null;
  /** Finished rounds, with every die revealed. */
  history: RoundResult[];
};

export type LiarsDiceView = Omit<LiarsDiceState, 'seed' | 'dice' | 'turnEndsAt'> & {
  /** Your own dice this round. Empty for spectators and players who are out. */
  yourDice: number[];
};

/** One player's dice for a round, always the same for the same seed. */
export function roll(seed: string, round: number, player: PlayerId, count: number): number[] {
  const random = seededRandom(seed, 'dice', round, player);
  return Array.from({ length: count }, () => random.integer(1, FACES)).sort((a, b) => a - b);
}

function rollAll({ seed, round, order, diceLeft }: LiarsDiceState): Dice {
  return Object.fromEntries(order.map((player) => [player, roll(seed, round, player, diceLeft[player]!)]));
}

/** How many dice match `face`. */
export function countFace(dice: Dice, face: number, onesWild: boolean): number {
  return Object.values(dice)
    .flat()
    .filter((die) => die === face || (onesWild && die === 1)).length;
}

const diceInPlay = (state: LiarsDiceState) => Object.values(state.diceLeft).reduce((sum, n) => sum + n, 0);

/** The next player after `player` who still has dice. That is `player` again if nobody else does. */
const nextWithDice = ({ order, diceLeft }: LiarsDiceState, player: PlayerId): PlayerId =>
  nextPlayer(order, player, (candidate) => diceLeft[candidate]! > 0);

function placeBid(state: LiarsDiceState, bid: Bid): LiarsDiceState {
  return { ...state, bids: [...state.bids, bid], turn: nextWithDice(state, bid.player) };
}

/** Reveal the dice, take one from whoever was wrong, and start the next round unless that ends the game. */
function callLiar(state: LiarsDiceState, caller: PlayerId): LiarsDiceState {
  const bid = state.bids.at(-1)!;
  const count = countFace(state.dice, bid.face, state.onesWild);
  const loser = count >= bid.quantity ? caller : bid.player;

  const settled = produce(state, (draft) => {
    draft.history.push({ round: state.round, bids: state.bids, caller, dice: state.dice, count, loser });
    draft.diceLeft[loser]! -= 1;
    draft.bids = [];
    draft.dice = {};
  });
  const starter = settled.diceLeft[loser]! > 0 ? loser : nextWithDice(settled, loser);
  if (nextWithDice(settled, starter) === starter) return { ...settled, turn: null };

  const next = { ...settled, round: settled.round + 1, turn: starter };
  return { ...next, dice: rollAll(next) };
}

function parseBid(quantity: unknown, face: unknown, state: LiarsDiceState): Result<LiarsDiceMove> {
  if (!isIntegerInRange(face, 1, FACES)) {
    return err(`face must be an integer from 1 to ${FACES}`);
  }
  const most = diceInPlay(state);
  if (!isIntegerInRange(quantity, 1, most)) {
    return err(`quantity must be an integer from 1 to ${most}, the number of dice in play`);
  }
  const last = state.bids.at(-1);
  if (last && (quantity < last.quantity || (quantity === last.quantity && face <= last.face))) {
    return err('A bid must have a higher quantity than the last one, or the same quantity of a higher face');
  }
  return ok({ action: 'bid', quantity, face });
}

/** Builds the view field by field, so a new state field stays secret until someone adds it here. */
function view(state: LiarsDiceState, viewer: PlayerId | null): LiarsDiceView {
  return {
    onesWild: state.onesWild,
    turnTimeMs: state.turnTimeMs,
    round: state.round,
    order: state.order,
    diceLeft: state.diceLeft,
    bids: state.bids,
    turn: state.turn,
    history: state.history,
    yourDice: (viewer !== null && state.dice[viewer]) || [],
  };
}

export const liarsDice = defineTurnBasedGame<LiarsDiceState, LiarsDiceMove, Config>({
  type: 'liars-dice',
  minPlayers: 2,
  maxPlayers: 6,

  parseConfig(input): Result<Config> {
    const options = parseOptions(input, { dice: 5, onesWild: true, turnTimeMs: null });
    if (!options.ok) return options;
    const { dice, onesWild, turnTimeMs } = options.value;
    if (!isIntegerInRange(dice, 1, MAX_DICE)) {
      return err(`dice must be an integer from 1 to ${MAX_DICE}`);
    }
    if (typeof onesWild !== 'boolean') return err('onesWild must be true or false');
    if (!isValidTimeLimit(turnTimeMs)) {
      return err('turnTimeMs must be a positive integer or null');
    }
    return ok({ dice, onesWild, turnTimeMs });
  },

  setup({ players, config, seed }) {
    const state: LiarsDiceState = {
      seed,
      onesWild: config.onesWild,
      turnTimeMs: config.turnTimeMs,
      turnEndsAt: null,
      round: 1,
      order: players,
      diceLeft: Object.fromEntries(players.map((player) => [player, config.dice])),
      dice: {},
      bids: [],
      turn: players[0]!,
      history: [],
    };
    return { ...state, dice: rollAll(state) };
  },

  parseMove(input, state): Result<LiarsDiceMove> {
    const { action, quantity, face } = fieldsOf(input);
    if (action === 'bid') return parseBid(quantity, face, state);
    if (action !== 'liar') {
      return err('Move must be { "action": "bid", "quantity": n, "face": n } or { "action": "liar" }');
    }
    return state.bids.length > 0 ? ok({ action }) : err('There is no bid to challenge yet');
  },

  applyMove(state, move, player) {
    if (move.action === 'liar') return ok(callLiar(state, player));
    return ok(placeBid(state, { player, quantity: move.quantity, face: move.face }));
  },

  turn: (state) => state.turn,
  turnTimer: {
    limitMs: (state) => state.turnTimeMs,
    onTimeout: (state, player) =>
      state.bids.length > 0 ? callLiar(state, player) : placeBid(state, { player, quantity: 1, face: 1 }),
  },
  outcome: (state) =>
    state.turn === null ? { winners: state.order.filter((player) => state.diceLeft[player]! > 0) } : null,
  view,
});
