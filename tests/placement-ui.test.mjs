import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHistory } from '../src/learn/placement.js';

test('placement history preserves previous results in order', () => {
  const previous = [{ date: '2026-01-01', level: 2 }];
  assert.deepEqual(appendHistory(previous, { date: '2026-06-03', level: 3 }), [
    { date: '2026-01-01', level: 2 }, { date: '2026-06-03', level: 3 },
  ]);
  assert.equal(previous.length, 1);
});
