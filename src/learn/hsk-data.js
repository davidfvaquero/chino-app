/**
 * hsk-data.js — the one way a screen loads HSK vocabulary.
 *
 * `loadHskWords(levels)` goes through src/data-url.js (so Spanish uses
 * `data/es/hsk/*.json`, cached per session) and normalizes every entry with the
 * exam's `normalizeWord`/`shortGloss`, so a word shows the same meaning in the
 * exam, the placement test and the tone trainer (hallazgo 7).
 *
 * A missing level file yields no words instead of failing the whole list.
 */
import { fetchData } from '../data-url.js';
import { isWord, normalizeWord } from './exam-gen.js';

/** Words of the given HSK levels, each with `level`, in file order. */
export async function loadHskWords(levels = [1, 2, 3, 4, 5, 6]) {
  const files = await Promise.all(levels.map((level) => fetchData(`hsk/${level}.json`).catch(() => null)));
  const words = [];
  files.forEach((data, index) => {
    for (const item of data?.items ?? []) {
      const word = normalizeWord(item);
      if (isWord(word)) words.push({ ...word, level: levels[index] });
    }
  });
  return words;
}
