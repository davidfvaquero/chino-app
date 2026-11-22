/**
 * home-path.test.mjs — the pure lesson-path logic of the Home screen
 * (browser-free, no npm deps).
 *
 * Covers buildPath (states, level grouping, review checkpoint every
 * REVIEW_EVERY), nextLessonNode, lessonRoute and continueTarget, plus the
 * presence of the `home.path.*` keys in the merged locales.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import {
  buildPath,
  flattenPath,
  nextLessonNode,
  lessonRoute,
  continueTarget,
  LEVEL_ORDER,
  LEVEL_GLYPHS,
  REVIEW_EVERY,
} from '../src/screens/home.js';

const LEVELS = [
  { level: 'hsk1', title: 'HSK 1', lessons: [{ id: 'hsk1-01' }, { id: 'hsk1-02' }, { id: 'hsk1-03' }, { id: 'hsk1-04' }] },
  { level: 'hsk2', title: 'HSK 2', lessons: [{ id: 'hsk2-01' }, { id: 'hsk2-02' }] },
];

const progressOf = (map) => (id) => map[id] ?? null;

test('buildPath marks done lessons, one current (first unfinished) and the rest open', () => {
  const groups = buildPath(LEVELS, progressOf({ 'hsk1-01': { completed: true }, 'hsk1-02': { completed: true } }));
  const hsk1 = groups[0];
  assert.equal(hsk1.level, 'hsk1');
  assert.equal(hsk1.total, 4);
  assert.equal(hsk1.done, 2);
  assert.equal(hsk1.glyph, '一');
  const states = hsk1.nodes.filter((n) => n.kind === 'lesson').map((n) => [n.id, n.state]);
  assert.deepEqual(states, [
    ['hsk1-01', 'done'],
    ['hsk1-02', 'done'],
    ['hsk1-03', 'current'],
    ['hsk1-04', 'open'],
  ]);
  // Only one current node in the whole path, even across levels.
  const currents = flattenPath(groups).filter((n) => n.state === 'current');
  assert.equal(currents.length, 1);
  assert.equal(currents[0].id, 'hsk1-03');
  // The second level has no progress: everything is open, nothing done.
  assert.deepEqual(groups[1].nodes.filter((n) => n.kind === 'lesson').map((n) => n.state), ['open', 'open']);
  assert.equal(groups[1].done, 0);
});

test('buildPath groups by level and inserts a review node every REVIEW_EVERY lessons', () => {
  assert.equal(REVIEW_EVERY, 3);
  const groups = buildPath(LEVELS, () => null);
  const hsk1 = groups[0].nodes;
  const reviewAfter = hsk1.filter((n) => n.kind === 'review').map((n) => n.afterIndex);
  assert.deepEqual(reviewAfter, [3]); // 4 lessons -> one checkpoint, after lesson 3
  // The review node sits right after the 3rd lesson node, not at the end.
  const kinds = hsk1.map((n) => (n.kind === 'review' ? 'review' : n.index));
  assert.deepEqual(kinds, [1, 2, 3, 'review', 4]);
  // Level 2 has only 2 lessons: no checkpoint.
  assert.equal(groups[1].nodes.filter((n) => n.kind === 'review').length, 0);
});

test('buildPath keeps lesson order and a stable level header per group', () => {
  const groups = buildPath(LEVELS, () => null);
  assert.deepEqual(groups.map((g) => g.level), ['hsk1', 'hsk2']);
  assert.deepEqual(groups.map((g) => g.title), ['HSK 1', 'HSK 2']);
  assert.equal(flattenPath(groups).length, 4 + 1 + 2); // 6 lessons + 1 review
});

test('nextLessonNode is the first unfinished lesson, null when everything is done', () => {
  const partial = buildPath(LEVELS, progressOf({ 'hsk1-01': { completed: true } }));
  assert.equal(nextLessonNode(partial).id, 'hsk1-02');
  const allDone = buildPath(LEVELS, () => ({ completed: true }));
  assert.equal(nextLessonNode(allDone), null);
});

test('lessonRoute adds ?level= only for non-default levels', () => {
  assert.equal(lessonRoute({ level: 'hsk1', id: 'hsk1-03' }), 'learn/lessons/hsk1-03');
  assert.equal(lessonRoute({ level: 'hsk2', id: 'hsk2-01' }), 'learn/lessons/hsk2-01?level=hsk2');
});

test('continueTarget: due cards win, then the current lesson, then Learn', () => {
  const node = { level: 'hsk2', id: 'hsk2-01', title: 'People' };
  assert.deepEqual(continueTarget({ due: 4, node }), { kind: 'review', path: 'review', n: 4 });
  assert.deepEqual(continueTarget({ due: 0, node }), { kind: 'lesson', path: 'learn/lessons/hsk2-01?level=hsk2', title: 'People' });
  assert.deepEqual(continueTarget({ due: 0, node: null }), { kind: 'learn', path: 'learn' });
});

test('LEVEL_ORDER carries the four HSK levels, each with a hanzi glyph', () => {
  assert.deepEqual(LEVEL_ORDER, ['hsk1', 'hsk2', 'hsk3', 'hsk4']);
  for (const level of LEVEL_ORDER) assert.equal(typeof LEVEL_GLYPHS[level], 'string');
});

test('home.path.* keys exist in the merged locales (en and es)', async () => {
  const localeUrl = new URL('../src/locales/', import.meta.url);
  const keys = [
    'home.path.continue',
    'home.path.review',
    'home.path.reviewNode',
    'home.path.reviewNodeLabel',
    'home.path.reviewNodeLabelWithCount',
    'home.path.reviewNodeAria',
    'home.path.nodeLabel',
    'home.path.levelProgress',
    'home.path.label',
    'home.path.more',
    'home.path.streak.one',
    'home.path.streak.other',
    'home.path.state.done',
    'home.path.state.current',
    'home.path.state.open',
  ];
  for (const code of ['en', 'es']) {
    const dict = await loadMergedLocale(localeUrl, code);
    for (const key of keys) {
      const value = key.split('.').reduce((o, k) => o?.[k], dict);
      assert.equal(typeof value, 'string', `${code}: missing ${key}`);
    }
  }
});

test('buildPath review nodes carry afterIndex for accessible naming', () => {
  const groups = buildPath(LEVELS, () => null);
  const hsk1 = groups[0];
  const reviews = hsk1.nodes.filter((n) => n.kind === 'review');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].afterIndex, 3);
  // With more lessons, multiple review nodes each have correct afterIndex
  const longLevels = [
    { level: 'hsk1', title: 'HSK 1', lessons: Array.from({ length: 10 }, (_, i) => ({ id: `hsk1-${String(i + 1).padStart(2, '0')}` })) },
  ];
  const longGroups = buildPath(longLevels, () => null);
  const longReviews = longGroups[0].nodes.filter((n) => n.kind === 'review').map((n) => n.afterIndex);
  assert.deepEqual(longReviews, [3, 6, 9]);
});
