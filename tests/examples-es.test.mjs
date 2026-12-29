// tests/examples-es.test.mjs
//
// The dictionary example sentences (public/data/examples, Tatoeba) must carry
// real Spanish in `es` for the words a beginner meets first. The Spanish UI
// shows `es` and calls it Spanish, so an empty `es` (or one that is just the
// English original) is a data bug, not a display detail — REVIEW-app-chino §5,
// the finding luna reported in step 11 (Diccionario > 你好 > Ejemplos showed
// «Good day, how are you?» as Spanish).
//
// Coverage is a priority, not a promise for every one of the 38k examples:
//   - HSK 1-4 words: every example must have a real Spanish translation;
//   - 你好: same rule. It is the word from the reported bug and the HSK lists
//     do not carry it as a vocabulary item, so it is pinned here;
//   - everything else may still fall back to English, but the UI marks it
//     («en inglés») and hides «Guardar frase» (see the UI test).
//
// Also guards the manual translations file: every id in
// scripts/examples-es-overrides.json must be in the data and used verbatim,
// so the file cannot rot, and the dataset may not grow more than 5 % over the
// 7,914,551 bytes it had before the Spanish pass.
//
// Run with `node --test tests/examples-es.test.mjs` or `npm test`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { englishHits } from '../scripts/check-sentences-es.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EX = path.join(ROOT, 'public', 'data', 'examples');
const OVERRIDES = path.join(ROOT, 'scripts', 'examples-es-overrides.json');

/** Bytes of public/data/examples/index.json before the Spanish pass. */
const BASELINE_BYTES = 7_914_551;
/** The task allows the dataset to grow at most 5 %. */
const MAX_BYTES = Math.floor(BASELINE_BYTES * 1.05);

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const index = read(path.join(EX, 'index.json'));
const overrides = fs.existsSync(OVERRIDES) ? read(OVERRIDES) : {};

/** HSK 1-4 vocabulary from public/data/hsk, plus the word from the bug report. */
const priority = new Set(['你好']);
for (const level of [1, 2, 3, 4]) {
  for (const item of read(path.join(ROOT, 'public', 'data', 'hsk', `${level}.json`)).items ?? []) {
    if (item.hanzi) priority.add(item.hanzi);
  }
}

/**
 * Examples whose Spanish text is right but names an English word: the detector
 * is a word list, so «Es reportero de la revista Time.» trips on "Time".
 */
const PROPER_NOUN_EXCEPTIONS = new Set([336642]);

/** Every shard, parsed: [{file, words}] with words = {word: [example]}. */
function loadShards() {
  const out = [];
  for (const shard of index.shardFiles) {
    out.push({ file: shard.file, words: read(path.join(EX, shard.file)) });
  }
  return out;
}

const shards = loadShards();

/** A real Spanish translation: present, not the English original, not English. */
function spanishProblem(example) {
  if (PROPER_NOUN_EXCEPTIONS.has(example.id)) return null;
  const es = typeof example.es === 'string' ? example.es.trim() : '';
  if (!es) return 'missing';
  if (es === String(example.en ?? '').trim()) return 'same as en';
  const hits = englishHits(es);
  if (hits.length) return `looks English (${hits.join(', ')})`;
  return null;
}

test('every example of an HSK 1-4 word has a real Spanish translation', () => {
  const bad = [];
  for (const { words } of shards) {
    for (const [word, list] of Object.entries(words)) {
      if (!priority.has(word)) continue;
      for (const example of list) {
        const problem = spanishProblem(example);
        if (problem) bad.push(`${word} #${example.id} (${problem}): ${example.zh} = ${example.es ?? example.en}`);
      }
    }
  }
  assert.deepEqual(bad, [], `${bad.length} HSK 1-4 example(s) without Spanish:\n${bad.slice(0, 20).join('\n')}`);
});

test('the reported example (你好, «Good day, how are you?») now reads in Spanish', () => {
  const list = shards.flatMap(({ words }) => words['你好'] ?? []);
  const reported = list.find((example) => example.id === 392248);
  assert.ok(reported, 'the Tatoeba sentence 392248 is still among the 你好 examples');
  assert.equal(reported.es, 'Hola, ¿cómo estás?');
  assert.equal(spanishProblem(reported), null);
});

test('no example stores the English original as its Spanish translation', () => {
  const bad = [];
  for (const { words } of shards) {
    for (const [word, list] of Object.entries(words)) {
      for (const example of list) {
        const es = typeof example.es === 'string' ? example.es.trim() : '';
        if (es && es === String(example.en ?? '').trim()) bad.push(`${word} #${example.id}: ${es}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('every manual translation is in the data and applied verbatim', () => {
  const ids = Object.keys(overrides);
  assert.ok(ids.length > 0, 'the overrides file has translations');

  const seen = new Map();
  for (const { words } of shards) {
    for (const list of Object.values(words)) {
      for (const example of list) seen.set(String(example.id), example);
    }
  }

  const missing = ids.filter((id) => !seen.has(id));
  assert.deepEqual(missing, [], `${missing.length} override id(s) are not in the examples data`);

  const wrong = ids.filter((id) => seen.get(id).es !== overrides[id]);
  assert.deepEqual(wrong, [], `${wrong.length} override(s) were not applied`);
});

test('the dataset did not grow more than 5 % over the pre-Spanish-pass size', () => {
  assert.ok(index.totalBytes > 0);
  assert.ok(
    index.totalBytes <= MAX_BYTES,
    `${index.totalBytes} bytes > ${MAX_BYTES} (baseline ${BASELINE_BYTES} + 5 %)`,
  );
});

test('the index describes the manual Spanish layer', () => {
  assert.match(index.note, /examples-es-overrides\.json/);
});
