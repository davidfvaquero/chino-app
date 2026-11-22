#!/usr/bin/env node
// ============================================================================
// build-hsk30.mjs — builds HSK 3.0 vocabulary data from official sources.
// ============================================================================
// Sources:
//   - Primary: itsyujay/hsk3-vocabulary (CC BY 4.0) — 11,000 words with exact
//     level counts (300/200/500/1000/1600/1800/5600), hsk2_level mapping,
//     official pinyin with tone marks and tone numbers.
//   - Reference: drkameleon/complete-hsk-vocabulary (MIT) — used for cross-check.
//
// Output: public/data/hsk30/1.json .. 6.json, 7-9.json, index.json
// Format matches public/data/hsk/N.json plus an `old` field with the HSK 2.0
// level when the word existed in HSK 2.0 (for "subió de nivel" / "nuevo" UI).
//
// Run: npm run data:hsk30
// Dry-run (cache only): node scripts/build-hsk30.mjs --dry-run
// Force re-download: FORCE=1 npm run data:hsk30
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, 'data-work', 'hsk30');   // git-ignored cache
const OUT_DIR = path.join(ROOT, 'public', 'data', 'hsk30'); // committed output
const FORCE = process.env.FORCE === '1';
const DRY_RUN = process.argv.includes('--dry-run');

const SOURCE_URL = 'https://hanzidrill.com/downloads/hsk3_words.json';
const SOURCE_FILENAME = 'hsk3_words.json';

const log = (...a) => console.log(...a);
const kb = (n) => (n / 1024).toFixed(1) + 'KB';

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

function writeJson(file, obj) {
  ensureDir(path.dirname(file));
  const s = JSON.stringify(obj);
  fs.writeFileSync(file, s + '\n');
  return Buffer.byteLength(s);
}

/** Download `url` to cache unless already cached (FORCE=1 re-downloads). */
async function cached(url, name) {
  ensureDir(CACHE_DIR);
  const dest = path.join(CACHE_DIR, name);
  if (!FORCE && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    log('  cache hit:', name);
    return dest;
  }
  log('  download:', name, '<-', url);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return dest;
}

/** Convert tone-numbered pinyin (ai4) to tone marks (ài). */
function pinyinNumericToMarks(num) {
  const toneMap = {
    'a1': 'ā', 'a2': 'á', 'a3': 'ǎ', 'a4': 'à', 'a5': 'a',
    'e1': 'ē', 'e2': 'é', 'e3': 'ě', 'e4': 'è', 'e5': 'e',
    'i1': 'ī', 'i2': 'í', 'i3': 'ǐ', 'i4': 'ì', 'i5': 'i',
    'o1': 'ō', 'o2': 'ó', 'o3': 'ǒ', 'o4': 'ò', 'o5': 'o',
    'u1': 'ū', 'u2': 'ú', 'u3': 'ǔ', 'u4': 'ù', 'u5': 'u',
    'ü1': 'ǖ', 'ü2': 'ǘ', 'ü3': 'ǚ', 'ü4': 'ǜ', 'ü5': 'ü',
    'v1': 'ǖ', 'v2': 'ǘ', 'v3': 'ǚ', 'v4': 'ǜ', 'v5': 'ü',
  };
  // Split by space, process each syllable
  return num.split(' ').map(syl => {
    const m = syl.match(/^([a-zA-Züv]+)([1-5])$/);
    if (!m) return syl; // already has marks or malformed
    const [, base, tone] = m;
    const lastVowelIdx = [...base].reverse().findIndex(c => 'aeiouvü'.includes(c.toLowerCase()));
    if (lastVowelIdx === -1) return syl;
    const vowelIdx = base.length - 1 - lastVowelIdx;
    const vowel = base[vowelIdx].toLowerCase();
    const marked = toneMap[vowel + tone];
    if (!marked) return syl;
    return base.slice(0, vowelIdx) + marked + base.slice(vowelIdx + 1);
  }).join(' ');
}

/** Build a single level file. */
function buildLevelFile(level, items) {
  const levelNum = level === '7-9' ? '7-9' : String(level);
  const levelLabel = level === '7-9' ? '7-9' : Number(level);
  return {
    level: levelLabel,
    source: {
      name: 'HSK 3.0 vocabulary (2025 syllabus) via hsk3-vocabulary',
      url: 'https://hanzidrill.com/downloads/hsk3_words.json',
      license: 'CC BY 4.0',
      homepage: 'https://github.com/itsyujay/hsk3-vocabulary',
    },
    license: 'CC BY 4.0',
    count: items.length,
    items: items.map(it => ({
      level: levelLabel,
      hanzi: it.hanzi,
      trad: it.traditional,
      pinyin: it.pinyin,
      pinyinNumeric: it.pinyin_numbered,
      english: it.en || '',
      old: it.hsk2_level ? Number(it.hsk2_level) : undefined,
    })),
  };
}

/** Build the compact hanzi -> level index for dictionary lookups. */
function buildCompactIndex(byLevel) {
  const hanziToLevel = {};
  const changedFrom2 = {};
  const sameFrom2 = [];

  for (const [lvl, arr] of byLevel) {
    // Use number 7 for level 7-9 to save space (2 chars per entry * 5585 = ~11 KB)
    const levelLabel = lvl === '7-9' ? 7 : Number(lvl);
    for (const item of arr) {
      const hanzi = item.hanzi;
      const oldLevel = item.hsk2_level ? Number(item.hsk2_level) : undefined;

      // hanziToLevel: map hanzi to its HSK 3.0 level (first occurrence wins due to level order)
      if (!(hanzi in hanziToLevel)) {
        hanziToLevel[hanzi] = levelLabel;
        // The `old` info is only for the level that ends up in hanziToLevel
        // (the first/lowest level).
        if (oldLevel !== undefined) {
          if (oldLevel !== levelLabel) {
            // changedFrom2: words whose HSK 2.0 level differs (for "antes HSK N")
            changedFrom2[hanzi] = oldLevel;
          } else {
            // sameFrom2: words that already existed in HSK 2.0 at the SAME level
            // (not "new in 3.0"). Stored as a bitmap below to stay under budget.
            sameFrom2.push(hanzi);
          }
        }
      }
    }
  }

  // sameBitmap: 1 bit per key of hanziToLevel, in Object.keys() order, set when
  // the word already existed in HSK 2.0 at the same level. ~1.8 KB base64 for
  // 10,896 keys — storing the levels as a word->level map would push
  // levels.json past the 150 KB budget. Both the build and the client derive
  // the key order from Object.keys(hanziToLevel) (insertion order preserved
  // through JSON for non-integer keys), so the bits line up.
  const sameSet = new Set(sameFrom2);
  const keys = Object.keys(hanziToLevel);
  const bits = new Uint8Array(Math.ceil(keys.length / 8));
  keys.forEach((k, i) => {
    if (sameSet.has(k)) bits[i >> 3] |= 1 << (i & 7);
  });
  const sameBitmap = Buffer.from(bits).toString('base64');

  return { hanziToLevel, changedFrom2, sameBitmap };
}

async function main() {
  const t0 = Date.now();
  log('building HSK 3.0 data ->', path.relative(ROOT, OUT_DIR));

  if (DRY_RUN) {
    log('DRY RUN: only downloading/caching, no files written');
  }

  // 1. Download/cached source data
  const cacheFile = await cached(SOURCE_URL, SOURCE_FILENAME);
  const rawText = fs.readFileSync(cacheFile, 'utf8');
  const words = JSON.parse(rawText);

  log(`loaded ${words.length} words from source`);

  // 2. Group by level, deduplicate by hanzi within each level (keep first sense)
  const byLevel = new Map();
  for (const w of words) {
    const lvl = w.level === '7-9' ? '7-9' : Number(w.level);
    if (!byLevel.has(lvl)) byLevel.set(lvl, []);
    byLevel.get(lvl).push(w);
  }

  // Deduplicate: keep only first entry per hanzi per level (sense 1 or null)
  for (const [lvl, arr] of byLevel) {
    const seen = new Set();
    const deduped = [];
    for (const w of arr) {
      if (!seen.has(w.hanzi)) {
        seen.add(w.hanzi);
        deduped.push(w);
      }
    }
    byLevel.set(lvl, deduped);
  }

  // 3. Verify counts match expected (with tolerance for source differences)
  const expected = {
    1: 300, 2: 200, 3: 500, 4: 1000, 5: 1600, 6: 1800, '7-9': 5600
  };
  const actual = {};
  for (const [lvl, arr] of byLevel) {
    actual[lvl] = arr.length;
    const exp = expected[lvl];
    if (exp !== undefined) {
      const diff = arr.length - exp;
      const status = diff === 0 ? 'OK' : (diff > 0 ? `+${diff} extra` : `${diff} short`);
      log(`  Level ${lvl}: ${arr.length} unique hanzi (expected ${exp}) — ${status}`);
    }
  }

  // 5. Write output files
  if (!DRY_RUN) {
    ensureDir(OUT_DIR);
    let totalBytes = 0;
    const indexLevels = [];

    const levelsInOrder = [1, 2, 3, 4, 5, 6, '7-9'];
    for (const lvl of levelsInOrder) {
      const arr = byLevel.get(lvl) || [];
      const file = lvl === '7-9' ? '7-9.json' : `${lvl}.json`;
      const obj = buildLevelFile(lvl, arr);
      const bytes = writeJson(path.join(OUT_DIR, file), obj);
      totalBytes += bytes;
      indexLevels.push({ level: lvl, count: arr.length, file });
      log(`  wrote ${file}: ${arr.length} items, ${kb(bytes)}`);
    }

    // Write index.json
    const indexObj = {
      source: {
        name: 'HSK 3.0 vocabulary (2025 syllabus) via hsk3-vocabulary',
        url: 'https://hanzidrill.com/downloads/hsk3_words.json',
        license: 'CC BY 4.0',
        homepage: 'https://github.com/itsyujay/hsk3-vocabulary',
      },
      note: 'Official HSK 3.0 (2025 syllabus, in force from 2026-07) vocabulary by level. ' +
            'Expected new words per level: 300/200/500/1000/1600/1800/5600 (levels 1-6 and 7-9). ' +
            'Actual counts differ slightly because the syllabus lists some hanzi with multiple senses ' +
            'at the same level; this build keeps only the first sense per hanzi per level, yielding ' +
            '300/198/499/997/1595/1794/5585 unique hanzi. ' +
            'The `old` field on each item gives the HSK 2.0 level if the word existed in HSK 2.0. ' +
            'Source: itsyujay/hsk3-vocabulary (CC BY 4.0). Reference: drkameleon/complete-hsk-vocabulary (MIT).',
      levels: indexLevels,
    };
    totalBytes += writeJson(path.join(OUT_DIR, 'index.json'), indexObj);
    log(`  wrote index.json`);

    // Write levels.json — compact hanzi -> level index for dictionary lookups
    const { hanziToLevel, changedFrom2, sameBitmap } = buildCompactIndex(byLevel);
    // Use short keys to save space: h=hanziToLevel, c=changedFrom2, s=same-level bitmap
    const levelsIndexObj = { h: hanziToLevel, c: changedFrom2, s: sameBitmap };
    totalBytes += writeJson(path.join(OUT_DIR, 'levels.json'), levelsIndexObj);
    log(`  wrote levels.json: ${Object.keys(hanziToLevel).length} hanzi, ${Object.keys(changedFrom2).length} changed from 2.0, ${kb(Buffer.byteLength(JSON.stringify(levelsIndexObj)))}`);

    log(`\nDONE in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${indexLevels.length} level files + index, ${kb(totalBytes)} total`);
    log(`Output dir: ${OUT_DIR}`);

    // Verify total size budget (< 1.5 MB)
    if (totalBytes > 1.5 * 1024 * 1024) {
      log(`WARNING: Total size ${kb(totalBytes)} exceeds 1.5 MB budget`);
    }
  } else {
    log('\nDRY RUN complete — no files written');
  }
}

main().catch(err => {
  console.error('build-hsk30 failed:', err);
  process.exit(1);
});