// Design round 2, task B — what is left after the source-text sweep: the copy
// the hubs and the affected screens need, checked as data. The menu structure
// and the rendered blocks are behaviour tests in tests/hubs.test.mjs now.
// Run with `node --test tests/design-ronda2b.test.mjs` or `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { MENU as LEARN } from '../src/screens/learn.js';
import { MENU as EXTRAS } from '../src/screens/extras.js';

const json = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));

const HUBS = { learn: LEARN, extras: EXTRAS };

test('both hubs carry a header for every block in both locales', () => {
  const en = json('src/locales/en.d/hubs.json');
  const es = json('src/locales/es.d/hubs.json');
  for (const [hub, menu] of Object.entries(HUBS)) {
    const enKeys = Object.keys(en.hubs[hub].groups).sort();
    const esKeys = Object.keys(es.hubs[hub].groups).sort();
    assert.deepEqual(esKeys, enKeys, `${hub}: group keys differ between locales`);
    for (const group of menu.groups) {
      assert.ok(en.hubs[hub].groups[group.key]?.trim(), `en ${hub}.${group.key} empty`);
      assert.ok(es.hubs[hub].groups[group.key]?.trim(), `es ${hub}.${group.key} empty`);
    }
  }
});

test('the pinyin quick state text exists in both locales', () => {
  for (const code of ['en', 'es']) {
    const value = json(`src/locales/${code}.d/settings.json`).settings.pinyin.quickState;
    assert.equal(typeof value, 'string');
    assert.match(value, /Pinyin: \{state\}/);
  }
});

test('the strokes board wording is the same idea in both locales', () => {
  assert.equal(json('src/locales/es.d/strokes.json').strokes.searchButton, 'Ver trazos');
  assert.equal(json('src/locales/en.d/strokes.json').strokes.searchButton, 'Show strokes');
});

test('the reader gives its speakers a named role in both locales', () => {
  assert.match(json('src/locales/es.d/read.json').read.speaker, /Hablante \{name\}/);
  assert.match(json('src/locales/en.d/read.json').read.speaker, /Speaker \{name\}/);
});
