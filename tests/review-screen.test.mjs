// Review screen (browser-free parts): interval previews, interval labels and
// locale-shard coverage. The DOM flow itself is checked in headless Chrome.
// Run with `node --test tests/review-screen.test.mjs` or `npm test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { previewIntervals, intervalText, titleKey, render, ratingFromKey } from '../src/screens/review.js';
import { grade, DAY_MS, newCardState, DEFAULT_EASE } from '../src/srs.js';

const T0 = 1_700_000_000_000;
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));

const flatKeys = (obj, parents = []) =>
  Object.entries(obj ?? {}).flatMap(([key, value]) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? flatKeys(value, [...parents, key])
      : [[...parents, key].join('.')],
  );

const shard = readJson(new URL('../src/locales/en.d/review.json', import.meta.url));
const filterShard = readJson(new URL('../src/locales/en.d/review-filter.json', import.meta.url));
const shell = readJson(new URL('../src/locales/en.json', import.meta.url));

test('module keeps the screen contract', () => {
  assert.equal(titleKey, 'screens.review.title');
  assert.equal(typeof render, 'function');
});

test('keyboard shortcuts 1-4 map to again/hard/good/easy and nothing else', () => {
  assert.equal(ratingFromKey('1'), 'again');
  assert.equal(ratingFromKey('2'), 'hard');
  assert.equal(ratingFromKey('3'), 'good');
  assert.equal(ratingFromKey('4'), 'easy');
  assert.equal(ratingFromKey('5'), null);
  assert.equal(ratingFromKey(' '), null);
  assert.equal(ratingFromKey('Enter'), null);
});

test('a brand new card shows four different real intervals: 1 min / 10 min / 1 d / 4 d', () => {
  const card = {
    id: 'x你|ni',
    hanzi: '你',
    pinyin: 'nǐ',
    english: ['you'],
    ...newCardState(T0),
  };
  assert.deepEqual(previewIntervals(card, T0), {
    again: 1 / 1440,
    hard: 10 / 1440,
    good: 1,
    easy: 4,
  });
  const texts = Object.keys(previewIntervals(card, T0)).map((rating) => {
    const { key, params } = intervalText(previewIntervals(card, T0)[rating]);
    return `${params.n}:${key}`;
  });
  assert.deepEqual(texts, ['1:review.interval.minutes', '10:review.interval.minutes', '1:review.interval.days', '4:review.interval.days']);
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    assert.equal(grade(card, rating, T0).due, T0 + previewIntervals(card, T0)[rating] * DAY_MS, `${rating} schedule matches its preview`);
  }
});

test('a mature card previews Again < Hard < Good < Easy', () => {
  const card = { id: 'd1', hanzi: '学', ease: DEFAULT_EASE, reps: 2, interval: 6, due: T0 };
  const preview = previewIntervals(card, T0);
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    assert.equal(preview[rating], grade(card, rating, T0).interval, `${rating} matches the scheduler`);
  }
  assert.ok(preview.again < preview.hard, 'again restarts the ladder');
  assert.ok(preview.hard < preview.good, 'hard is shorter than good');
  assert.ok(preview.good < preview.easy, 'easy is longer than good');
});

test('previewIntervals does not mutate the card', () => {
  const card = { id: 'd2', hanzi: '好', ease: DEFAULT_EASE, reps: 3, interval: 15, due: T0 };
  const before = structuredClone(card);
  previewIntervals(card, T0 + 5 * DAY_MS);
  assert.deepEqual(card, before);
});

test('intervalText picks minutes / hours / days / months / years and never goes below 1', () => {
  assert.deepEqual(intervalText(1 / 1440), { key: 'review.interval.minutes', params: { n: 1 } });
  assert.deepEqual(intervalText(10 / 1440), { key: 'review.interval.minutes', params: { n: 10 } });
  assert.deepEqual(intervalText(2 / 24), { key: 'review.interval.hours', params: { n: 2 } });
  assert.deepEqual(intervalText(1), { key: 'review.interval.days', params: { n: 1 } });
  assert.deepEqual(intervalText(29), { key: 'review.interval.days', params: { n: 29 } });
  assert.deepEqual(intervalText(30), { key: 'review.interval.months', params: { n: 1 } });
  assert.deepEqual(intervalText(45), { key: 'review.interval.months', params: { n: 2 } });
  assert.deepEqual(intervalText(365), { key: 'review.interval.years', params: { n: 1 } });
  assert.deepEqual(intervalText(730), { key: 'review.interval.years', params: { n: 2 } });
  assert.deepEqual(intervalText(0), { key: 'review.interval.days', params: { n: 1 } });
  assert.deepEqual(intervalText(undefined), { key: 'review.interval.days', params: { n: 1 } });
});

test('every static text key used by the screen exists in the shard', () => {
  const source = readFileSync(new URL('../src/screens/review.js', import.meta.url), 'utf8');
  const staticKeys = [...source.matchAll(/\bt\(\s*'([^']+)'/g)].map((match) => match[1]);
  assert.ok(staticKeys.length > 0, 'the screen reads its texts from i18n');
  const available = new Set(flatKeys(shard).concat(flatKeys(filterShard)).concat(flatKeys(shell)));
  for (const key of staticKeys) {
    assert.ok(available.has(key), `missing locale key: ${key}`);
  }
  // the rating labels are built from a template, so check all four by hand
  for (const rating of ['again', 'hard', 'good', 'easy']) {
    assert.ok(available.has(`review.ratings.${rating}`), `missing rating label: ${rating}`);
  }
});

test('the review shard only owns review.* keys and collides with nothing', () => {
  const own = flatKeys(shard);
  assert.ok(own.length > 0);
  for (const key of own) {
    assert.ok(key.startsWith('review.'), `key outside the review.* prefix: ${key}`);
  }
  const shellKeys = new Set(flatKeys(shell));
  for (const key of own) {
    assert.ok(!shellKeys.has(key), `duplicate locale key also in en.json: ${key}`);
  }
});