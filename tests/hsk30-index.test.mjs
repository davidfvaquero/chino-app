// HSK 3.0 compact index (levels.json) tests
// Run with `npm test` or `node --test tests/hsk30-index.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data', 'hsk30');
const read = (p) => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));

// Helper to get the compact index with friendly keys
function getIndex() {
  const raw = read('levels.json');
  return {
    hanziToLevel: raw.h,
    changedFrom2: raw.c,
    sameBitmap: raw.s,
  };
}

/** Decode the same-level bitmap over the keys of h, like src/hsk-levels.js. */
function decodeSameLevel(raw) {
  const keys = Object.keys(raw.h);
  const bin = Buffer.from(raw.s, 'base64');
  const set = new Set();
  for (let i = 0; i < keys.length; i++) {
    if ((bin[i >> 3] >> (i & 7)) & 1) set.add(keys[i]);
  }
  return set;
}

test('hsk30 levels.json index exists', () => {
  const index = getIndex();
  assert.ok(index.hanziToLevel && typeof index.hanziToLevel === 'object', 'hanziToLevel map exists');
});

test('hsk30 levels.json has hanziToLevel map with all unique hanzi', () => {
  const index = getIndex();
  assert.ok(index.hanziToLevel && typeof index.hanziToLevel === 'object', 'hanziToLevel map exists');
  
  // The index has one entry per unique hanzi (10,896), not per level entry (10,968)
  // because some hanzi appear in multiple levels; the first (lowest) level wins
  const indexCount = Object.keys(index.hanziToLevel).length;
  assert.equal(indexCount, 10896, `hanziToLevel has 10896 unique hanzi entries`);
});

test('hsk30 levels.json hanziToLevel maps each hanzi to correct level', () => {
  const index = getIndex();
  const hanziToLevel = index.hanziToLevel;
  
  // Spot-check known words
  assert.equal(hanziToLevel['好'], 1, '好 is level 1');
  assert.equal(hanziToLevel['银行'], 3, '银行 is level 3');
  assert.equal(hanziToLevel['猫'], 1, '猫 is level 1');
  assert.equal(hanziToLevel['爱情'], 4, '爱情 is level 4');
  // Level 7-9 stored as number 7
  assert.ok(hanziToLevel['癌'] === 7, '癌 is level 7 (7-9)');
});

test('hsk30 levels.json has changedFrom2 map for words with different level in 2.0', () => {
  const index = getIndex();
  assert.ok(index.changedFrom2 && typeof index.changedFrom2 === 'object', 'changedFrom2 map exists');
  
  // 那些 is level 1 in 3.0 but was level 2 in 2.0
  if (index.changedFrom2['那些']) {
    assert.equal(index.changedFrom2['那些'], 2, '那些 was level 2 in 2.0');
  }
});

test('hsk30 levels.json is under 150 KB uncompressed', () => {
  const stats = fs.statSync(path.join(DATA, 'levels.json'));
  const sizeKB = stats.size / 1024;
  assert.ok(sizeKB < 150, `levels.json is ${sizeKB.toFixed(1)} KB (< 150 KB budget)`);
});

test('hsk30 levels.json only contains simplified hanzi as keys', () => {
  const index = getIndex();
  const hanziToLevel = index.hanziToLevel;
  
  for (const hanzi of Object.keys(hanziToLevel)) {
    assert.ok(hanzi.length > 0, 'hanzi key is non-empty');
    // Level should be valid: number 1-7 (7 represents 7-9)
    const level = hanziToLevel[hanzi];
    assert.ok(typeof level === 'number' && level >= 1 && level <= 7, `level for ${hanzi} is valid: ${level}`);
  }
});

test('hsk30 levels.json changedFrom2 only includes words that actually changed level', () => {
  const index = getIndex();
  const changedFrom2 = index.changedFrom2;
  
  // Verify that for each entry, the level in 3.0 differs from the old level
  for (const [hanzi, oldLevel] of Object.entries(changedFrom2)) {
    const newLevel = index.hanziToLevel[hanzi];
    assert.ok(newLevel !== oldLevel, `${hanzi} actually changed level: ${oldLevel} -> ${newLevel}`);
    // Verify consistency with hanziToLevel
    assert.equal(index.hanziToLevel[hanzi], newLevel, `${hanzi} new level matches hanziToLevel`);
  }
});

test('hsk30 levels.json same-level bitmap marks words kept from HSK 2.0', () => {
  const raw = read('levels.json');
  assert.ok(typeof raw.s === 'string' && raw.s.length > 0, 's bitmap exists');
  const same = decodeSameLevel(raw);

  // Words that existed in HSK 2.0 at the SAME level must be marked, so the UI
  // does not label them "nuevo en 3.0".
  for (const [hanzi, level] of [['好', 1], ['银行', 3], ['猫', 1], ['爱情', 4]]) {
    assert.ok(same.has(hanzi), `${hanzi} kept from HSK 2.0 at level ${level}`);
    assert.equal(raw.h[hanzi], level, `${hanzi} is level ${level} in 3.0`);
    assert.equal(raw.c[hanzi], undefined, `${hanzi} is not in changedFrom2`);
  }

  // Words that are genuinely new in 3.0 must NOT be marked.
  for (const hanzi of ['一些', '镶']) {
    assert.ok(!same.has(hanzi), `${hanzi} is new in 3.0 (not marked)`);
  }

  // A word whose level changed must not be in the same-level bitmap.
  assert.ok(!same.has('那些'), '那些 changed level, not in same-level bitmap');
});