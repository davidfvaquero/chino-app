/**
 * i18n-keys.test.mjs — every literal `t('key')` in src/ must exist in the
 * English dictionary, in both languages.
 *
 * This replaces the seven per-screen copies of the same scan (review,
 * dictionary, pronounce, hardwords, hsk-lists, dictation, grammar). One rule,
 * one place: a screen cannot ship a key nobody translated, and no test is tied
 * to a file's wording. `node scripts/check-i18n.mjs` still reports English keys
 * that have no Spanish yet; this test fails when a key is missing from English
 * (a typo shows the raw key on screen).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { loadMergedLocale } from '../scripts/build-locales.mjs';

const LOCALES = new URL('../src/locales/', import.meta.url);
const SRC = new URL('../src/', import.meta.url);

const files = (dir, out = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
    if (entry.isDirectory()) {
      if (entry.name === 'locales') continue; // the dictionaries themselves
      files(url, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(url);
    }
  }
  return out;
};

/** Literal keys only: `t('a.b')`, `t(\`a.b\`)`, `t('a.b', {...})`. Templates and
 *  concatenations (`t('exam.section.' + x)`) are dynamic and skipped. */
const keyPattern = /\bt\(\s*(['"`])([A-Za-z][\w.-]*)\1\s*[,)]/g;

/** Drop comments so a docstring example is not read as a real key. */
const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const keysOf = (source) =>
  [...stripComments(source).matchAll(keyPattern)].map((match) => match[2]).filter((key) => !key.includes('${'));

const has = (dict, dotted) => dotted.split('.').every((part, index, all) => {
  const node = all.slice(0, index + 1).reduce((value, key) => value?.[key], dict);
  return node !== undefined;
});

const en = await loadMergedLocale(LOCALES, 'en');
const es = await loadMergedLocale(LOCALES, 'es');

test('every literal t() key used in src/ exists in en and es', () => {
  const problems = [];
  let seen = 0;
  for (const url of files(SRC)) {
    const module = url.pathname.slice(url.pathname.lastIndexOf('/src/') + 1);
    for (const key of new Set(keysOf(readFileSync(url, 'utf8')))) {
      seen += 1;
      if (!has(en, key)) problems.push(`${module}: missing en key ${key}`);
      if (!has(es, key)) problems.push(`${module}: missing es key ${key}`);
    }
  }
  assert.ok(seen > 100, `the scan found the screens' keys (${seen})`);
  assert.deepEqual(problems, [], `untranslated t() keys:\n${problems.join('\n')}`);
});
