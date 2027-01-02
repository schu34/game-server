/**
 * @gs/sdk/random — randomness for games: dice, shuffles, who goes first.
 *
 * Separate from `@gs/sdk` so that clients, which have no use for it, don't load the hash function.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { createView, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Seed } from '#src/index.ts';
import { isIntegerInRange } from '#src/validate.ts';

export type SeededRandom = {
  /** An integer from `min` to `max` (inclusive), each equally likely. */
  integer(min: number, max: number): number;
  /** The same items in a random order. Doesn't change the array it's given. */
  shuffle<TItem>(items: readonly TItem[]): TItem[];
};

/**
 * A random generator that always gives the same results for the same seed and scope.
 *
 * EACH SEED AND SCOPE TOGETHER MUST BE UNIQUE. A second generator with the same ones repeats the first one's results, so
 * put everything that tells this use from the others in the scope. If each player rolls their own dice every round, that
 * is `seededRandom(state.seed, 'dice', state.round, player)`: without `player`, they would all roll the same.
 *
 * Keep only `setup`'s `seed` in your state. Don't put the generator itself there: it isn't JSON.
 *
 * THE SEED IS SECRET. Anyone who has it can work out every roll and card, so leave it out of `view`. The scope needn't be:
 * clients can read the game's code, so assume that they know it. The results
 * themselves are safe to show: they reveal nothing about the seed or about other results.
 */
export function seededRandom(seed: Seed, ...scope: (string | number)[]): SeededRandom {
  // JSON turns NaN and Infinity into null, so a bug in the scope would repeat the same results unnoticed.
  if (!scope.every((part) => typeof part === 'string' || Number.isFinite(part))) {
    throw new RangeError(`A scope can only have strings and finite numbers, not ${scope.join(', ')}`);
  }
  // SHA-256 keeps the seed's full strength. A 32-bit generator could be brute-forced from the cards a player can
  // see, which would give away the ones they can't. It isn't Node's or the browser's own SHA-256: UIs import games, but
  // browsers don't have `node:crypto`, and their `crypto.subtle` is asynchronous.
  let counter = 0;
  const below = (limit: number): number => {
    const unbiased = 2 ** 32 - (2 ** 32 % limit);
    for (;;) {
      const hash = sha256(utf8ToBytes(JSON.stringify([seed, scope, counter++])));
      const value = createView(hash).getUint32(0);
      if (value < unbiased) return value % limit;
    }
  };

  const integer = (min: number, max: number): number => {
    if (!Number.isSafeInteger(min) || !isIntegerInRange(max, min, min + 2 ** 32 - 1)) {
      throw new RangeError(`Can't pick an integer from ${min} to ${max}`);
    }
    return min + below(max - min + 1);
  };

  return {
    integer,
    shuffle(items) {
      const shuffled = [...items];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = integer(0, i);
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      return shuffled;
    },
  };
}
