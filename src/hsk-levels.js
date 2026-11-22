/**
 * hsk-levels.js — HSK level lookup and the pure list logic the vocabulary
 * screen and the dictionary label share. No DOM, no literals: the UI formats
 * what these functions return with t() (src/locales/*.d/hsk-lists.json and
 * dict.json).
 *
 * Data (generated, see scripts/build-hsk30.mjs and scripts/build-data.mjs):
 *   data/hsk30/levels.json         Compact hanzi -> level index for dictionary.
 *                                  { h: {hanzi: level}, c: {hanzi: oldLevel},
 *                                    s: bitmap }
 *                                  level 7 = 7-9. `c` holds only the words whose
 *                                  HSK 2.0 level differs; `s` is a base64 bitmap
 *                                  over the keys of `h` (Object.keys order) with
 *                                  a bit set for words that already existed in
 *                                  HSK 2.0 at the same level. Only < 150 KB.
 *   data/hsk30/{1..6,7-9}.json     HSK 3.0 (2025 syllabus). Items carry `old`:
 *                                  the HSK 2.0 level when the word already existed.
 *   data/hsk/{1..6}.json           HSK 2.0
 *
 * Dictionary lookups use only levels.json (one <150 KB request, cached).
 * The 7 level files are only loaded by the Vocabulary screen, one level at a time.
 */
import { fetchData } from './data-url.js';

/** Versions offered in Settings; 3.0 is the official one and the default. */
export const HSK_VERSIONS = ['2.0', '3.0'];
export const DEFAULT_HSK_VERSION = '3.0';

export const HSK30_LEVELS = ['1', '2', '3', '4', '5', '6', '7-9'];
export const HSK20_LEVELS = ['1', '2', '3', '4', '5', '6'];

/** Vocabulary list page size and the cap for one "add level" tap. */
export const PAGE_SIZE = 50;
export const ADD_ALL_LIMIT = 50;

/** Levels of a version, in order. */
export function levelsFor(version) {
  return version === '2.0' ? HSK20_LEVELS : HSK30_LEVELS;
}

/** Data path (relative to public/data) of one level file. */
export function levelFile(version, level) {
  return `${version === '2.0' ? 'hsk' : 'hsk30'}/${level}.json`;
}

/** True when `value` is a version the app knows. */
export function isHskVersion(value) {
  return HSK_VERSIONS.includes(value);
}

/**
 * Rows to show for one page: the first `shown` items.
 * A virtual list is not needed for 50-row pages.
 */
export function pageOf(items, shown, size = PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  return list.slice(0, Math.max(0, Number(shown) || 0));
}

/**
 * Client-side search over the loaded level: hanzi, accented pinyin, numeric
 * pinyin and the English gloss. Empty query = everything.
 */
export function filterWords(items, query) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list;
  const compact = q.replace(/\s+/g, '');
  return list.filter((word) => {
    const hanzi = String(word?.hanzi ?? '');
    const pinyin = String(word?.pinyin ?? '').toLowerCase();
    const numeric = String(word?.pinyinNumeric ?? '').toLowerCase();
    const english = String(word?.english ?? '').toLowerCase();
    return (
      hanzi.includes(q) ||
      pinyin.includes(q) ||
      numeric.includes(compact) ||
      english.includes(q)
    );
  });
}

/** Next batch for "add the whole level": words not in the deck yet, max 50. */
export function addBatch(items, addedHanzi, limit = ADD_ALL_LIMIT) {
  const done = addedHanzi instanceof Set ? addedHanzi : new Set(addedHanzi ?? []);
  const list = Array.isArray(items) ? items : [];
  return list.filter((word) => word?.hanzi && !done.has(word.hanzi)).slice(0, limit);
}

/**
 * Label parts for a word's HSK tag, ready for t():
 *   HSK 3.0 · level 2 · before HSK 1 · new in 3.0
 * `tag` is `{ level, old }` from the 3.0 data (old is the 2.0 level, or null).
 */
export function hskLabelParts(tag, version) {
  if (!tag) return [];
  const parts = [{ key: 'dict.hskLevel', params: { version, level: tag.level } }];
  if (version === '3.0') {
    if (tag.old && tag.old !== tag.level) {
      parts.push({ key: 'dict.hskBefore', params: { level: tag.old } });
    } else if (!tag.old) {
      parts.push({ key: 'dict.hskNew', params: {} });
    }
  }
  return parts;
}

/** level -> Promise<items>, so a level file is fetched at most once. */
const lists = new Map();

/** Items of one level (fetched on first use, then cached). Throws on failure. */
export function loadLevel(version, level) {
  const key = `${version}:${level}`;
  let pending = lists.get(key);
  if (!pending) {
    pending = fetchData(levelFile(version, level)).then((data) => data?.items ?? []);
    pending.catch(() => lists.delete(key)); // a network failure is retried later
    lists.set(key, pending);
  }
  return pending;
}

/** Compact index cache for dictionary lookups. */
let indexCache = null;
let indexPending = null;

/** Cache of the "existed in HSK 2.0 at the same level" Set for the loaded index. */
let sameLevelSet = null;
let sameLevelFor = null;

/** Decode a base64 string to bytes (atob in the browser, Buffer in Node). */
function decodeBase64(str) {
  if (typeof atob === 'function') {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(str, 'base64'));
}

/**
 * Set of words in `index` that already existed in HSK 2.0 at the same level,
 * decoded from the `s` bitmap over the keys of `h` (build order). Built once.
 */
function sameLevelWords(index) {
  if (sameLevelFor === index && sameLevelSet) return sameLevelSet;
  const keys = Object.keys(index?.h ?? {});
  const bytes = index?.s ? decodeBase64(index.s) : new Uint8Array(0);
  const set = new Set();
  for (let i = 0; i < keys.length; i++) {
    if ((bytes[i >> 3] >> (i & 7)) & 1) set.add(keys[i]);
  }
  sameLevelSet = set;
  sameLevelFor = index;
  return set;
}

/** Load the compact hanzi -> level index (levels.json). */
async function loadIndex() {
  if (indexCache) return indexCache;
  if (!indexPending) {
    indexPending = fetchData('hsk30/levels.json')
      .then(data => {
        indexCache = data;
        return data;
      })
      .catch(err => {
        indexPending = null;
        throw err;
      });
  }
  return indexPending;
}

/**
 * { level, old } for a hanzi in `version`, or null when the word is not in that
 * list. Uses the compact levels.json index for HSK 3.0 (single <150 KB request).
 * For HSK 2.0, walks the levels in order (legacy behavior, unchanged).
 */
export async function lookupTag(hanzi, version) {
  const word = String(hanzi ?? '');
  if (!word) return null;
  
  if (version === '3.0') {
    const index = await loadIndex();
    const level = index.h?.[word];
    if (level === undefined) return null;
    // Convert level 7 back to '7-9' for UI consistency
    const displayLevel = level === 7 ? '7-9' : level;
    // `old` = HSK 2.0 level: the changed level from `c`, or the same level when
    // the word was in 2.0 at that level (`s` bitmap), else null (new in 3.0).
    let old = index.c?.[word] ?? null;
    if (old === null && sameLevelWords(index).has(word)) old = level;
    return { level: displayLevel, old };
  }
  
  // HSK 2.0: walk levels in order (unchanged)
  for (const level of levelsFor(version)) {
    const items = await loadLevel(version, level);
    const hit = items.find((item) => item.hanzi === word || item.trad === word);
    if (hit) return { level: hit.level ?? level, old: hit.old ?? null };
  }
  return null;
}

/** Drop the session cache (tests / a data refresh). */
export function resetHskCache() {
  lists.clear();
  indexCache = null;
  indexPending = null;
  sameLevelSet = null;
  sameLevelFor = null;
}