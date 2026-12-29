/**
 * anki-operation.test.mjs — two previews that finish out of order: the stale
 * one must be discarded, and confirm acts on the operation it was built from.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOperationQueue } from '../src/anki/operation.js';

test('a preview that finishes after a newer one is discarded', () => {
  const operations = createOperationQueue();
  const tokenA = operations.begin(); // read A (slow)
  const tokenB = operations.begin(); // user picks B meanwhile
  const opB = { name: 'B', preview: { cards: 2 } };
  const opA = { name: 'A', preview: { cards: 9 } };

  assert.equal(operations.accept(tokenB, opB), opB, 'B publishes');
  assert.equal(operations.accept(tokenA, opA), null, 'A is stale and discarded');
  assert.equal(operations.current(), opB, 'the confirm button sees B');
  assert.equal(operations.current().name, 'B');
});

test('a replaced preview cannot be confirmed', () => {
  const operations = createOperationQueue();
  const op = operations.accept(operations.begin(), { name: 'A' });
  operations.clear(); // user pressed Cancel
  assert.notEqual(operations.current(), op);
  assert.equal(operations.current(), null);
});
