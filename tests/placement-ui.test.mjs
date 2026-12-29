import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHistory, levelRows } from '../src/learn/placement.js';

test('placement breakdown hides levels with no questions', () => {
  const rows = levelRows({ 1: { correct: 0, total: 0, skipped: 0 }, 2: { correct: 3, total: 5, skipped: 1 } });
  assert.deepEqual(rows, [['2', { correct: 3, total: 5, skipped: 1 }]]);
});

test('placement history preserves previous results in order', () => {
  const previous = [{ date: '2026-01-01', level: 2 }];
  assert.deepEqual(appendHistory(previous, { date: '2026-06-03', level: 3 }), [
    { date: '2026-01-01', level: 2 }, { date: '2026-06-03', level: 3 },
  ]);
  assert.equal(previous.length, 1);
});
