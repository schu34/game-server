import assert from 'node:assert/strict';
import { it } from 'node:test';

// Deliberately failing, to check that CI blocks the merge. Never merge this.
it('fails on purpose', () => {
  assert.equal(1, 1);
});
