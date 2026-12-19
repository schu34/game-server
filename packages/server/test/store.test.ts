import { MemoryStore } from '../src/index.ts';
import { CasStore } from './fixtures/cas-store.ts';
import { testStoreContract } from './fixtures/store-contract.ts';

testStoreContract('MemoryStore', () => new MemoryStore());

// Not a real store, but it proves that the contract can be met by compare-and-set with retries.
testStoreContract('CasStore fixture', () => new CasStore({ conflicts: 1 }));
