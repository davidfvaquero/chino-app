/**
 * hsk-levels.js — HSK level lookup and the pure list logic the vocabulary
 * screen and the dictionary label share. No DOM, no literals: the UI formats
 * what these functions return with t() (src/locales/*.d/hsk-lists.json and
 * dict.json).
 *
 * Data (generated, see scripts/build-hsk30.mjs and scripts/build-data.mjs):
 *   data/hsk30/{1..6,7-9}.json   HSK 3.0 (2025 syllabus). Items carry `old`:
 *                                the HSK 2.0 level when the word already existed.
 *   data/hsk/{1..6}.json         HSK 2.0
 *
 * Only the level being looked at is fetched, and each file is cached once per
 * session. `lookupTag()` walks the levels in order and stops at the first hit,
 * so a common word never downloads the 7-9 list.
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

/**
 * { level, old } for a hanzi in `version`, or null when the word is not in that
 * list. Walks the levels in order and stops at the first match.
 */
export async function lookupTag(hanzi, version) {
  const word = String(hanzi ?? '');
  if (!word) return null;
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
}