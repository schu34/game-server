import type { JsonObject } from '@gs/sdk';
import { MemoryStore, type GameStore } from '#src/index.ts';
import { CasStore } from '#test/fixtures/cas-store.ts';
import { testStoreContract } from '#test/fixtures/store-contract.ts';

testStoreContract('MemoryStore', () => new MemoryStore());

// Not a real store, but it proves that the contract can be met by compare-and-set with retries.
testStoreContract('CasStore fixture', () => new CasStore({ conflicts: 1 }));

/** Never runs. `tsc` fails if an update callback becomes able to change the record it's given, at any depth. */
export const updateCallbacksCannotChangeTheRecord = (store: GameStore) =>
  store.update('id', (record) => {
    // @ts-expect-error read-only
    record.version += 1;
    // @ts-expect-error read-only
    record.players.push({ id: 'p1', name: 'Ann', keyHash: '' });
    // @ts-expect-error read-only
    record.players[0]!.name = 'Ben';
    if (record.status !== 'lobby') {
      // @ts-expect-error read-only
      (record.state as JsonObject).turn = 1;
    }
    return { next: null, result: null };
  });
