import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { seededRandom } from '../src/random.ts';
import { testSeed } from '../src/testing.ts';

const rolls = (seed: string, ...scope: (string | number)[]) => {
  const random = seededRandom(testSeed(seed), ...scope);
  return Array.from({ length: 20 }, () => random.integer(1, 6));
};

describe('seededRandom', () => {
  it('repeats itself for the same seed and scope, and for nothing else', () => {
    assert.deepEqual(rolls('s', 'dice', 1), rolls('s', 'dice', 1));
    for (const other of [rolls('t', 'dice', 1), rolls('s', 'dice', 2), rolls('s', 'dice'), rolls('s', 'dice1')]) {
      assert.notDeepEqual(other, rolls('s', 'dice', 1));
    }
    assert.notDeepEqual(rolls('s', 'a', 'b'), rolls('s', 'ab'));
  });

  it('picks every integer in the range about equally often, ends included', () => {
    const random = seededRandom(testSeed('s'));
    const counts = new Map<number, number>();
    for (let i = 0; i < 6000; i++) {
      const value = random.integer(-2, 3);
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    assert.deepEqual(
      [...counts.keys()].sort((a, b) => a - b),
      [-2, -1, 0, 1, 2, 3],
    );
    for (const count of counts.values()) assert.ok(count > 850 && count < 1150, String(count));
  });

  it('favours no part of a range that does not divide evenly into the random numbers behind it', () => {
    const random = seededRandom(testSeed('s'));
    const third = 2 ** 30;
    let inFirstThird = 0;
    for (let i = 0; i < 1500; i++) if (random.integer(0, 3 * third - 1) < third) inFirstThird++;
    assert.ok(inFirstThird > 400 && inFirstThird < 600, String(inFirstThird)); // about 750 if it were biased
  });

  it('never changes what a seed gives, because saved games depend on it', () => {
    assert.deepEqual(rolls('s', 'dice', 1).slice(0, 10), [6, 5, 4, 3, 4, 1, 1, 1, 2, 4]);
  });

  it('only takes a seed, not any string, which players might know', () => {
    // @ts-expect-error -- the type checker refuses it
    assert.doesNotThrow(() => seededRandom('some-game', 1));
  });

  it('refuses a scope that would be mistaken for another', () => {
    for (const part of [NaN, Infinity, undefined as unknown as number]) {
      assert.throws(() => seededRandom(testSeed('s'), 'deck', part), RangeError, String(part));
    }
  });

  it('refuses a range it cannot pick from', () => {
    const random = seededRandom(testSeed('s'));
    assert.equal(random.integer(4, 4), 4);
    assert.doesNotThrow(() => random.integer(1, 2 ** 32)); // the widest there is
    for (const [min, max] of [
      [2, 1],
      [0, 1.5],
      [0.5, 2],
      [0, 2 ** 32],
    ] as const) {
      assert.throws(() => random.integer(min, max), RangeError);
    }
  });

  it('shuffles every item into a new array, in any order', () => {
    const items = ['a', 'b', 'c'];
    const random = seededRandom(testSeed('s'));
    const orders = new Set<string>();
    for (let i = 0; i < 200; i++) orders.add(random.shuffle(items).join(''));
    assert.deepEqual([...orders].sort(), ['abc', 'acb', 'bac', 'bca', 'cab', 'cba']);
    assert.deepEqual(items, ['a', 'b', 'c']);
    assert.deepEqual(random.shuffle([]), []);
  });
});
