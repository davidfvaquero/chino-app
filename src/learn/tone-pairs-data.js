// Data layer for the “tone pairs” lesson: group HSK 1-3 words by their tone
// pair (1-1 … 4-4 plus the neutral-tone ones 1-0 … 4-0) and flag tone sandhi.
//
// Pure functions only. Input is the `items` array of public/data/hsk/{1,2,3}.json
// (hanzi, pinyin, pinyinNumeric, english). Pass the matching public/data/es/hsk
// items as the second argument to get the Spanish gloss in `es`.
//
// Neutral tone (5 in the HSK files, 0 in CC-CEDICT) is labelled 0 here.

// Tone numbers of a two-syllable pinyinNumeric string, [] for anything else.
// Rejects erhua (hua1r5), separators-only syllables, unknown letters, 1 or 3
// syllables. Accepts spaces, hyphens and apostrophes between the syllables.
function silabas(value) {
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (!text || !/^[a-züv0-5\s'-]+$/iu.test(text)) return [];
  const parts = text.match(/[a-züv]+[0-5]/giu) || [];
  if (parts.length !== 2 || parts.some(part => /^r[0-5]$/i.test(part))) return [];
  const remainder = text.replace(/[a-züv]+[0-5]/giu, '');
  if (!/^[\s'-]*$/.test(remainder) || !/^[a-züv]+[0-5](?:[\s'-]*[a-züv]+[0-5])$/iu.test(text)) return [];
  return parts;
}

/** "ni3 hao3" -> [3, 3]; "xie4xie5" -> [4, 0]; anything not cleanly two syllables -> []. */
export function extraerTonos(pinyinNumeric) {
  return silabas(pinyinNumeric).map(part => Number(part.at(-1)) % 5);
}

/**
 * Group two-syllable words by tone pair.
 * @param {Array} items  HSK items.
 * @param {Array} [esItems]  public/data/es/hsk items ({hanzi, english}) — adds `es`.
 * @returns {Record<string, Array>} always the 20 keys, empty lists included.
 */
export function agruparPorPares(items, esItems = []) {
  const groups = {};
  for (const first of [1, 2, 3, 4]) {
    for (const second of [1, 2, 3, 4, 0]) groups[`${first}-${second}`] = [];
  }
  const es = new Map();
  for (const item of esItems || []) {
    if (item?.hanzi && item.english && !es.has(item.hanzi)) es.set(item.hanzi, item.english);
  }
  for (const item of items) {
    const parts = silabas(item?.pinyinNumeric);
    if (!parts.length) continue;
    const tones = parts.map(part => Number(part.at(-1)) % 5);
    const [first, second] = tones;
    const key = `${first}-${second}`;
    if (!groups[key]) continue;
    const word = { ...item };
    const esGloss = es.get(item.hanzi);
    if (esGloss) word.es = esGloss;

    let sandhi;
    // 3 + 3 -> 2 + 3 (nǐ hǎo -> ní hǎo).
    if (first === 3 && second === 3) {
      sandhi = { tipo: '3-3', sonido: `${parts[0].slice(0, -1)}2 ${parts[1]}` };
    }
    // 不 bu4 before tone 4 -> bu2. The HSK list already ships bu2dan4 for 不但,
    // so accept a first syllable that is written bu2 or bu4.
    if (item.hanzi?.startsWith('不') && /^bu[24]$/i.test(parts[0]) && second === 4) {
      sandhi = { tipo: 'bu', sonido: `${parts[0].slice(0, -1)}2 ${parts[1]}` };
    }
    // 一 yi1 -> yi2 before tone 4, yi4 before 1/2/3. Same tolerance: the list
    // already stores yi2xia4 / yi4qi3.
    if (item.hanzi?.startsWith('一') && /^yi[124]$/i.test(parts[0]) && second >= 1 && second <= 4) {
      sandhi = { tipo: 'yi', sonido: `${parts[0].slice(0, -1)}${second === 4 ? 2 : 4} ${parts[1]}` };
    }
    groups[key].push(sandhi ? { ...word, sandhi } : word);
  }
  return groups;
}
