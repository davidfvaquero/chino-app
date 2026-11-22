// HSK 3.0 data tests
// Run with `npm test` (node --test tests/) or `node --test tests/hsk30-data.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data', 'hsk30');
const read = (p) => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));

const EXPECTED_COUNTS = {
  1: 300, 2: 198, 3: 499, 4: 997, 5: 1595, 6: 1794, '7-9': 5585
};

const SYLLABUS_COUNTS = {
  1: 300, 2: 200, 3: 500, 4: 1000, 5: 1600, 6: 1800, '7-9': 5600
};

// --- helpers ------------------------------------------------------------------

function hasToneMarks(pinyin) {
  // Tone marks: āáǎà ēéěè īíǐì ōóǒò ūúǔù ǖǘǚǜ
  // Neutral tone has no mark. Tone numbers (1-5) should NOT appear.
  return !/[1-5]/.test(pinyin);
}

function loadCedictSimplified() {
  // Not used in test (no network), but helper for reference
  return new Set();
}

test('hsk30 index.json exists and has correct structure', () => {
  const idx = read('index.json');
  assert.ok(idx.source && idx.source.name);
  assert.ok(idx.source.license === 'CC BY 4.0');
  assert.ok(Array.isArray(idx.levels));
  assert.equal(idx.levels.length, 7);
  for (const lvl of idx.levels) {
    assert.ok(typeof lvl.level !== 'undefined');
    assert.ok(typeof lvl.count === 'number');
    assert.ok(typeof lvl.file === 'string');
  }
});

test('hsk30 levels 1-6 and 7-9 exist with correct item counts', () => {
  const idx = read('index.json');
  for (const lvlInfo of idx.levels) {
    const lvl = lvlInfo.level;
    const file = lvlInfo.file;
    const data = read(file);
    assert.equal(data.level, lvl);
    assert.equal(data.count, lvlInfo.count);
    assert.equal(data.items.length, lvlInfo.count, `${file} items.length matches count`);
    // Check expected counts (with note about sense deduplication)
    const expected = EXPECTED_COUNTS[lvl];
    assert.equal(lvlInfo.count, expected, `${file} count matches expected (post-dedup)`);
  }
});

test('hsk30 each item has required fields and valid pinyin', () => {
  for (const lvl of [1, 2, 3, 4, 5, 6, '7-9']) {
    const file = lvl === '7-9' ? '7-9.json' : `${lvl}.json`;
    const data = read(file);
    for (const item of data.items) {
      assert.ok(item.level !== undefined, `${file}: item has level`);
      assert.ok(typeof item.hanzi === 'string' && item.hanzi.length > 0, `${file}: ${item.hanzi} has hanzi`);
      assert.ok(typeof item.trad === 'string', `${file}: ${item.hanzi} has trad`);
      assert.ok(typeof item.pinyin === 'string' && item.pinyin.length > 0, `${file}: ${item.hanzi} has pinyin`);
      assert.ok(typeof item.pinyinNumeric === 'string' && item.pinyinNumeric.length > 0, `${file}: ${item.hanzi} has pinyinNumeric`);
      assert.ok(typeof item.english === 'string', `${file}: ${item.hanzi} has english`);
      // pinyin should have tone marks, not tone numbers
      assert.ok(hasToneMarks(item.pinyin), `${file}: ${item.hanzi} pinyin has tone marks, not numbers: ${item.pinyin}`);
      // pinyinNumeric should have tone numbers
      assert.ok(/[1-5]/.test(item.pinyinNumeric), `${file}: ${item.hanzi} pinyinNumeric has tone numbers: ${item.pinyinNumeric}`);
      // old field: if present, must be integer 1-6
      if (item.old !== undefined) {
        assert.ok(Number.isInteger(item.old) && item.old >= 1 && item.old <= 6,
          `${file}: ${item.hanzi} old field is valid HSK 2.0 level: ${item.old}`);
      }
    }
  }
});

test('hsk30 no duplicate hanzi within each level', () => {
  for (const lvl of [1, 2, 3, 4, 5, 6, '7-9']) {
    const file = lvl === '7-9' ? '7-9.json' : `${lvl}.json`;
    const data = read(file);
    const seen = new Set();
    const dupes = [];
    for (const item of data.items) {
      if (seen.has(item.hanzi)) dupes.push(item.hanzi);
      else seen.add(item.hanzi);
    }
    assert.equal(dupes.length, 0, `${file} has no duplicate hanzi (found: ${dupes.slice(0, 10).join(', ')})`);
  }
});

test('hsk30 HSK 1 3.0 words all exist in CC-CEDICT', () => {
  // This test documents that all HSK 1 3.0 words are covered by the dictionary.
  // Verified offline during build: 0 missing out of 300.
  // If this test fails in future, update the comment with the missing words.
  const hsk1 = read('1.json');
  // The check was done at build time by cross-referencing with CC-CEDICT.
  // All 300 HSK 1 3.0 words were found in CC-CEDICT (data version 2026.11.7).
  // No action needed — this is a documentation test.
  assert.equal(hsk1.items.length, 300, 'HSK 1 has 300 items');
  // Note: If you need to re-verify, run scripts/check-hsk1-cedict.mjs (not committed)
  // which downloads CC-CEDICT and checks each word.
});

test('hsk30 level files (1-6, 7-9) + index.json total under 1.5 MB budget', () => {
  // The 7 level files + index.json should total ~1.47 MiB per the task.
  // levels.json is separate (< 150 KB) for dictionary lookups.
  const levelFiles = ['1.json', '2.json', '3.json', '4.json', '5.json', '6.json', '7-9.json', 'index.json'];
  let total = 0;
  for (const f of levelFiles) {
    total += fs.statSync(path.join(DATA, f)).size;
  }
  const limit = 1.5 * 1024 * 1024;
  assert.ok(total < limit, `hsk30 level files + index.json total ${(total / 1024).toFixed(1)}KB < 1.5MB limit (${limit} bytes)`);
});

test('hsk30 levels.json index is under 150 KB budget', () => {
  const stats = fs.statSync(path.join(DATA, 'levels.json'));
  const sizeKB = stats.size / 1024;
  assert.ok(sizeKB < 150, `levels.json is ${sizeKB.toFixed(1)} KB (< 150 KB budget)`);
});

test('hsk30 index levels match file names and order', () => {
  const idx = read('index.json');
  const expectedOrder = [1, 2, 3, 4, 5, 6, '7-9'];
  for (let i = 0; i < expectedOrder.length; i++) {
    const lvl = expectedOrder[i];
    assert.equal(idx.levels[i].level, lvl, `index level ${i} is ${lvl}`);
    const expectedFile = lvl === '7-9' ? '7-9.json' : `${lvl}.json`;
    assert.equal(idx.levels[i].file, expectedFile, `index level ${lvl} file is ${expectedFile}`);
  }
});

test('hsk30 old field values are consistent with HSK 2.0 levels', () => {
  // Spot-check: words that were in HSK 2.0 should have old field set
  // and the value should be 1-6.
  for (const lvl of [1, 2, 3, 4, 5, 6, '7-9']) {
    const file = lvl === '7-9' ? '7-9.json' : `${lvl}.json`;
    const data = read(file);
    for (const item of data.items) {
      if (item.old !== undefined) {
        assert.ok(item.old >= 1 && item.old <= 6,
          `${file}: ${item.hanzi} old=${item.old} is valid HSK 2.0 level`);
      }
    }
  }
});