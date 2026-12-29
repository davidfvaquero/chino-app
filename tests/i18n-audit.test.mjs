/**
 * i18n-audit.test.mjs — fails when a translation or a literal text comes back.
 *
 * Same inventory as `node scripts/audit-i18n.mjs` (the dev tool a human runs to
 * see the whole list), reduced to the two rules the app must never break:
 *   1. every English UI key has a Spanish twin (not empty, same {placeholders},
 *      no TODO marker, not a copy of the English);
 *   2. no user-visible text is written by hand in src/**\/*.js — it comes from
 *      t(), or it is one of the justified exceptions listed in
 *      `scripts/audit-i18n.mjs` (hanzi, pinyin, proper names, codes).
 *
 * Behaviour test: it reads the dictionaries and the source the app ships, not
 * a snapshot of a screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditLocales, auditCode } from '../scripts/audit-i18n.mjs';

test('every English UI key has a Spanish translation', async () => {
  const f = await auditLocales();
  assert.deepEqual(f.missingInEs, [], 'keys with no Spanish text (they would fall back to English)');
  assert.deepEqual(f.missingInEn, [], 'Spanish keys with no English twin');
  assert.deepEqual(f.empty, [], 'empty translations');
  assert.deepEqual(f.todo, [], 'TODO markers left in a translation');
  assert.deepEqual(
    f.placeholders.map((p) => p.key),
    [],
    'a {placeholder} differs between Spanish and English',
  );
  assert.deepEqual(
    f.identical.map((i) => i.key),
    [],
    'Spanish text identical to the English (untranslated copy): add it to IDENTICAL_ALLOWED with a reason if it is a name',
  );
});

test('no literal UI text in the code outside t()', async () => {
  const { hits } = await auditCode();
  assert.deepEqual(
    hits.map((h) => `${h.file}:${h.line} ${h.sink} "${h.value}"`),
    [],
    'user-visible text must come from t(); move it to src/locales/{es,en}.d/',
  );
});
