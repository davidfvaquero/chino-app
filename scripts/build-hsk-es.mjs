// scripts/build-hsk-es.mjs
//
// Builds the missing Spanish HSK vocabulary files
// (public/data/es/hsk/5.json and 6.json) and repairs any level 1-4 gloss that
// still contains English (public/data/es/hsk/4.json had 18 half-translated
// entries, e.g. "estándar; norma; criterio; such as").
//
// Every gloss written here is SHORT: one sense, at most 5 words, no
// parentheticals, no "see …"/"variant of" cross references. The exam generator
// applies the same rule at run time (src/learn/exam-gen.js shortGloss), so a
// word whose Spanish gloss is missing is left out of the Spanish list and the
// exam drops it — never showing the English meaning inside the Spanish app.
//
// Spanish sources, in order:
//   1. the translated gloss already shipped for that word
//   2. the Spanish dictionary public/data/es/dict (CC-CEDICT translated; every
//      entry shares its id with public/data/dict)
//
// Run: node scripts/build-hsk-es.mjs [--report]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shortGloss } from '../src/learn/exam-gen.js';
import { englishHits } from './check-sentences-es.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');
const LEVELS = [1, 2, 3, 4, 5, 6];
const read = (file) => JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));

/** Spanish dictionary rows grouped by simplified hanzi (id joins both languages). */
function spanishDictionary() {
  const manifest = read('dict/manifest.json');
  const english = new Map();
  const spanish = new Map();
  for (const shard of manifest.shardFiles) {
    const file = shard.file ?? shard;
    for (const row of read(`dict/${file}`)) english.set(row.id, row);
    const translated = path.join(DATA, 'es', 'dict', file);
    if (fs.existsSync(translated)) {
      for (const row of JSON.parse(fs.readFileSync(translated, 'utf8'))) spanish.set(row.id, row);
    }
  }
  const byHanzi = new Map();
  for (const row of english.values()) {
    const translation = spanish.get(row.id);
    if (!translation || !Array.isArray(translation.defs)) continue;
    const list = byHanzi.get(row.simp) ?? [];
    list.push({ pinyin: row.pinyin, defs: translation.defs });
    byHanzi.set(row.simp, list);
  }
  return byHanzi;
}

const toneless = (value) => String(value ?? '').normalize('NFD')
  .replace(/[\u0300-\u036f]/gu, '').replace(/[0-9\s'-]/gu, '').toLowerCase();

/**
 * Words the Spanish dictionary has no usable gloss for (only a cross reference,
 * an erhua variant or a missing entry). Written by hand, same short style.
 */
const GLOSS_OVERRIDES = new Map(Object.entries({
  大厦: 'edificio',
  干活儿: 'trabajar',
  纪录: 'récord',
  系领带: 'atarse la corbata',
  桔子: 'mandarina',
  欧洲: 'Europa',
  使劲儿: 'esforzarse',
  与其: 'en vez de',
  大伙儿: 'todos',
  简体字: 'caracteres simplificados',
  墨水儿: 'tinta',
  纳闷儿: 'estar desconcertado',
  纽扣儿: 'botón',
  气功: 'qigong',
  儒家: 'confucianismo',
  涮火锅: 'cocer en olla caliente',
  泰斗: 'autoridad destacada',
  玩意儿: 'cosa',
  贤惠: 'virtuosa',
  馅儿: 'relleno',
  元宵节: 'Fiesta de los Faroles',
  做主: 'decidir',
}));

/** Best Spanish gloss for a word: its shipped translation first, dictionary second. */
function glossFor(item, shippedByHanzi, dictionary) {
  if (GLOSS_OVERRIDES.has(item.hanzi)) return { gloss: GLOSS_OVERRIDES.get(item.hanzi), source: 'override' };
  const shipped = (shippedByHanzi.get(item.hanzi)?.english ?? '').trim();
  if (shipped && !englishHits(shipped).length) return { gloss: shipped, source: 'translated' };
  const rows = dictionary.get(item.hanzi) ?? [];
  const exact = rows.filter((row) => toneless(row.pinyin) === toneless(item.pinyin))
    .sort((a, b) => b.defs.length - a.defs.length);
  const ordered = [...exact, ...rows.filter((row) => !exact.includes(row))];
  for (const row of ordered) {
    const gloss = shortGloss(row.defs.join('; '));
    if (gloss) return { gloss, source: 'dictionary' };
  }
  const repaired = shortGloss(shipped);
  if (repaired) return { gloss: repaired, source: 'repaired' };
  return { gloss: '', source: 'none' };
}

const report = [];
const dictionary = spanishDictionary();
for (const level of LEVELS) {
  const english = read(`hsk/${level}.json`);
  const currentFile = path.join(DATA, 'es', 'hsk', `${level}.json`);
  const previous = fs.existsSync(currentFile) ? read(`es/hsk/${level}.json`) : null;
  const originalPretty = fs.existsSync(currentFile)
    && fs.readFileSync(currentFile, 'utf8').trim().includes('\n');
  const shippedByHanzi = new Map((previous?.items ?? []).map((row) => [row.hanzi, row]));
  const items = english.items.map((item) => {
    const { gloss, source } = glossFor(item, shippedByHanzi, dictionary);
    report.push({ level, hanzi: item.hanzi, gloss, source });
    // Same question mark convention as the rest of the Spanish content.
    const text = String(item.english ?? '').includes('?') && gloss && !gloss.includes('¿') ? `¿${gloss}?` : gloss;
    return { ...item, english: text };
  });
  const missing = items.filter((item) => !item.english).length;
  const output = previous
    ? { ...previous, items }
    : {
      level,
      source: english.source,
      license: english.license,
      count: items.length,
      items,
    };
  const changed = !previous || previous.count !== items.length
    || JSON.stringify(previous.items) !== JSON.stringify(items);
  if (changed) fs.writeFileSync(currentFile, JSON.stringify(output, null, originalPretty ? 2 : 0));
  const repaired = report.filter((row) => row.level === level && row.source === 'repaired').length;
  console.log(`hsk${level}: ${items.length} palabras, ${missing} sin glosa en español (${(missing / items.length * 100).toFixed(1)}%), ${repaired} reparadas`);
}

// The app finds translated files through this listing (src/data-url.js).
const listingFile = path.join(DATA, 'es', 'files.json');
const listing = JSON.parse(fs.readFileSync(listingFile, 'utf8'));
const merged = [...new Set([...listing, ...LEVELS.map((level) => `hsk/${level}.json`)])].sort();
fs.writeFileSync(listingFile, `${JSON.stringify(merged, null, 2)}\n`);

if (process.argv.includes('--report')) {
  for (const row of report.filter((entry) => entry.source === 'dictionary' || entry.source === 'none').slice(0, 60)) {
    console.log(`${row.level} ${row.hanzi} ${row.gloss || '(sin glosa)'} [${row.source}]`);
  }
}
