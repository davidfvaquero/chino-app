// Design round 2, task C — review hints and dictionary display: the copy and
// the pure helpers. The four source-text assertions this file used to make
// (REVIEW_MODES.map, 'class: hint', 'dict-gloss', 'linear-gradient') are gone:
// renaming a constant broke them without changing what the user sees.
// Run with `node --test tests/design-ronda2c.test.mjs` or `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { REVIEW_MODES } from '../src/screens/review.js';
import { distinctDefs } from '../src/dictionary.js';

const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));

// ------------------------------------------------------------- review hints

test('every review mode has a one-line hint and a label in both languages', () => {
  const en = readJson(new URL('../src/locales/en.d/review-modes.json', import.meta.url));
  const es = readJson(new URL('../src/locales/es.d/review-modes.json', import.meta.url));
  for (const mode of REVIEW_MODES) {
    assert.ok(en.reviewMode.hint[mode]?.trim(), `en hint missing for ${mode}`);
    assert.ok(es.reviewMode.hint[mode]?.trim(), `es hint missing for ${mode}`);
    assert.ok(en.reviewMode.mode[mode]?.trim(), `en label missing for ${mode}`);
    assert.ok(es.reviewMode.mode[mode]?.trim(), `es label missing for ${mode}`);
  }
  assert.deepEqual(Object.keys(es.reviewMode.hint).sort(), Object.keys(en.reviewMode.hint).sort());
  assert.deepEqual(Object.keys(es.reviewMode.mode).sort(), Object.keys(en.reviewMode.mode).sort());
});

// --------------------------------------------------------- dictionary display

test('distinctDefs collapses near-identical glosses and caps the count', () => {
  assert.deepEqual(distinctDefs(['to thank', 'thanks', 'thank you']), ['to thank']);
  assert.deepEqual(distinctDefs(['hello', 'hi']), ['hello', 'hi']);
  assert.deepEqual(distinctDefs(['one', 'two', 'three', 'four', 'five']), ['one', 'two', 'three']);
  assert.deepEqual(distinctDefs([]), []);
  assert.deepEqual(distinctDefs(undefined), []);
  assert.deepEqual(distinctDefs(['', '  ']), []);
});

test('the "in English" label exists in both dictionary shards', () => {
  const en = readJson(new URL('../src/locales/en.d/dict.json', import.meta.url));
  const es = readJson(new URL('../src/locales/es.d/dict.json', import.meta.url));
  assert.equal(en.dict.defsEnglish, 'Definitions in English');
  assert.equal(es.dict.defsEnglish, 'Definiciones en inglés');
});

// ----------------------------------------------------- reading-list pinyin

test('the reading index carries a pinyin for every title', () => {
  const en = readJson(new URL('../public/data/readings/hsk1/index.json', import.meta.url));
  const es = readJson(new URL('../public/data/es/readings/hsk1/index.json', import.meta.url));
  assert.equal(en.length, 40);
  assert.equal(es.length, 40);
  for (const r of en) assert.ok(r.pinyin?.trim(), `missing pinyin for ${r.id}`);
  // es mirrors en, same ids and same (non-translatable) pinyin
  assert.deepEqual(es.map((r) => r.id), en.map((r) => r.id));
  assert.deepEqual(es.map((r) => r.pinyin), en.map((r) => r.pinyin));
});
