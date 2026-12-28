import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectHanzi as pickPractice } from '../src/learn/hanzi-dia-logic.js';
import { gradeAttempt } from '../src/learn/hanzi-dia-practice.js';

const data = (path) => JSON.parse(readFileSync(new URL(`../public/data/${path}`, import.meta.url)));
const strokeIndex = data('strokes/index.json');

test('all six levels have a daily character from local stroke data', () => {
  const date = new Date(2026, 11, 29);
  for (let level = 1; level <= 6; level++) {
    const words = data(`hsk/${level}.json`).items;
    const daily = pickPractice({ date, words, strokeIndex, level });
    assert.ok(daily, `missing HSK ${level}`);
    assert.ok(Object.hasOwn(strokeIndex.lookup, daily.hanzi));
    assert.equal(pickPractice({ date, words, strokeIndex, level }).hanzi, daily.hanzi);
  }
});

test('solo grades the entire ordered attempt, including reversed and missing strokes', () => {
  const medians = [[[100, 100], [800, 100]], [[500, 300], [500, 900]]];
  assert.deepEqual(gradeAttempt(medians, medians), { errors: 0, score: 100 });
  assert.deepEqual(gradeAttempt([[...medians[0]].reverse(), medians[1]], medians), { errors: 1, score: 50 });
  assert.deepEqual(gradeAttempt([...medians].reverse(), medians), { errors: 2, score: 0 });
  assert.deepEqual(gradeAttempt(medians.slice(0, 1), medians), { errors: 1, score: 50 });
});
