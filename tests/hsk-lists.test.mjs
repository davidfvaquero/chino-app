// HSK 3.0 vocabulary screen: the logic, without a DOM.
// Levels, level labels, paged lists and the 50-per-tap add batch.
// Run with `node --test tests/hsk-lists.test.mjs` or `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DEFAULT_HSK_VERSION,
  HSK30_LEVELS,
  HSK20_LEVELS,
  PAGE_SIZE,
  ADD_ALL_LIMIT,
  levelsFor,
  levelFile,
  filterWords,
  pageOf,
  addBatch,
  hskLabelParts,
} from '../src/hsk-levels.js';
import { DEFAULTS, setSetting } from '../src/settings.js';

test('HSK 3.0 is the default version, and only 2.0/3.0 are accepted', async () => {
  assert.equal(DEFAULT_HSK_VERSION, '3.0');
  assert.equal(DEFAULTS.hskVersion, '3.0');
  await assert.rejects(() => setSetting('hskVersion', '9.0'));
});

test('each version has its own level list and data files', () => {
  assert.deepEqual(levelsFor('3.0'), HSK30_LEVELS);
  assert.deepEqual(HSK30_LEVELS, ['1', '2', '3', '4', '5', '6', '7-9']);
  assert.deepEqual(levelsFor('2.0'), HSK20_LEVELS);
  assert.equal(levelFile('3.0', '7-9'), 'hsk30/7-9.json');
  assert.equal(levelFile('2.0', '4'), 'hsk/4.json');
  // relative paths only: the app runs under /chino-app/
  assert.ok(!levelFile('3.0', '1').startsWith('/'));
});

const words = [
  { level: 1, hanzi: '爱', pinyin: 'ài', pinyinNumeric: 'ai4', english: 'to love' },
  { level: 1, hanzi: '八', pinyin: 'bā', pinyinNumeric: 'ba1', english: 'eight' },
  { level: '7-9', hanzi: '银行', pinyin: 'yínháng', pinyinNumeric: 'yin2hang2', english: 'bank' },
];

test('search matches hanzi, accented/numeric pinyin and the English gloss', () => {
  assert.deepEqual(filterWords(words, '银').map((w) => w.hanzi), ['银行']);
  assert.deepEqual(filterWords(words, 'yínháng').map((w) => w.hanzi), ['银行']);
  assert.deepEqual(filterWords(words, 'yin2hang2').map((w) => w.hanzi), ['银行']);
  assert.deepEqual(filterWords(words, 'bank').map((w) => w.hanzi), ['银行']);
  assert.deepEqual(filterWords(words, '  ').length, 3, 'an empty query shows the level');
  assert.deepEqual(filterWords(words, 'zzz'), []);
});

test('the list is paged 50 rows at a time', () => {
  assert.equal(PAGE_SIZE, 50);
  const many = Array.from({ length: 160 }, (_, i) => ({ hanzi: `w${i}` }));
  assert.equal(pageOf(many, 50).length, 50);
  assert.equal(pageOf(many, 150).length, 150, 'showing more never drops the first page');
  assert.equal(pageOf(many, 100).length, 100);
  assert.deepEqual(pageOf(many, 0), []);
});

test('adding a whole level stops at 50 words and skips what is already added', () => {
  assert.equal(ADD_ALL_LIMIT, 50);
  const many = Array.from({ length: 120 }, (_, i) => ({ hanzi: `w${i}` }));
  const batch = addBatch(many, new Set(['w0', 'w1']));
  assert.equal(batch.length, 50);
  assert.equal(batch[0].hanzi, 'w2', 'words already in the deck are skipped');
  assert.equal(addBatch([], new Set()).length, 0);
});

test('the HSK label says the level, and what changed from 2.0', () => {
  assert.deepEqual(hskLabelParts({ level: 2, old: 2 }, '3.0'), [
    { key: 'dict.hskLevel', params: { version: '3.0', level: 2 } },
  ]);
  assert.deepEqual(hskLabelParts({ level: 1, old: 3 }, '3.0'), [
    { key: 'dict.hskLevel', params: { version: '3.0', level: 1 } },
    { key: 'dict.hskBefore', params: { level: 3 } },
  ]);
  assert.deepEqual(hskLabelParts({ level: 4, old: null }, '3.0'), [
    { key: 'dict.hskLevel', params: { version: '3.0', level: 4 } },
    { key: 'dict.hskNew', params: {} },
  ]);
  // HSK 2.0 has no "changed from 2.0" note.
  assert.deepEqual(hskLabelParts({ level: '7-9', old: null }, '2.0'), [
    { key: 'dict.hskLevel', params: { version: '2.0', level: '7-9' } },
  ]);
  assert.deepEqual(hskLabelParts(null, '3.0'), []);
});

test('every text key the screen uses exists in both locale shards', () => {
  const source = readFileSync(new URL('../src/learn/hsk-lists.js', import.meta.url), 'utf8');
  const keys = [...source.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]).filter((key) => !key.includes('*'));
  assert.ok(keys.length > 10, 'the screen reads its copy from i18n');
  const en = JSON.parse(readFileSync(new URL('../src/locales/en.d/hsk-lists.json', import.meta.url), 'utf8'));
  const es = JSON.parse(readFileSync(new URL('../src/locales/es.d/hsk-lists.json', import.meta.url), 'utf8'));
  const flat = (obj, parents = []) =>
    Object.entries(obj).flatMap(([key, value]) =>
      value !== null && typeof value === 'object' ? flat(value, [...parents, key]) : [[...parents, key].join('.')],
    );
  const have = new Set(flat(en).concat(flat(es)));
  for (const key of keys) assert.ok(have.has(key), `missing locale key in en/es: ${key}`);
});