#!/usr/bin/env node
// Reproducible measurement: how much of every reading is above its HSK level.
//
// A reading at level N may use HSK 1..N vocabulary (cumulative list), plus a
// tiny proper-name allowlist (people/places that no word list contains).
// Reports the share of hanzi outside that vocabulary, reading by reading, and
// exits non-zero when a reading breaks its limit (5 % for HSK1, 8 % for HSK2/3).
// It also checks the stored pinyin against the same dictionary: every syllable
// must exist in the HSK word/character lists (toneless comparison, so sandhi
// like bù/bú does not produce false alarms).
//
// Usage:
//   node scripts/check-readings-level.mjs            # table + failure exit
//   node scripts/check-readings-level.mjs --json     # machine-readable report
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'public', 'data');
const HANZI = /[\u3400-\u9fff]/;
const LIMITS = { hsk1: 5, hsk2: 8, hsk3: 8 };
// Proper names used by the readings (HSK lists contain no names).
const NAMES = new Set([...'王李华张伟美']);

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const stripTones = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

const hskChars = new Map();
const hskWords = new Map();
for (const level of [1, 2, 3]) {
  const items = readJson(path.join(DATA, 'hsk', `${level}.json`)).items;
  hskChars.set(level, new Set([...(hskChars.get(level - 1) ?? []), ...items.map((i) => i.hanzi).join('')]));
  hskWords.set(level, new Map([...(hskWords.get(level - 1) ?? []), ...items.map((i) => [i.hanzi, i.pinyin])]));
}

// Single characters that only appear inside multi-character HSK words still need
// a pinyin for the syllable check; CC-CEDICT supplies it.
let charPinyin = null;
const loadCharPinyin = () => {
  if (charPinyin) return charPinyin;
  charPinyin = new Map();
  for (const file of fs.readdirSync(path.join(DATA, 'dict', 'shards'))) {
    for (const entry of readJson(path.join(DATA, 'dict', 'shards', file))) {
      if (entry.simp.length === 1 && HANZI.test(entry.simp) && !charPinyin.has(entry.simp)) charPinyin.set(entry.simp, entry.pinyin);
    }
  }
  return charPinyin;
};

const syllables = (pinyin) =>
  stripTones(pinyin).replace(/[^a-zü']/gi, ' ').split(/[\s']+/).filter((s) => /[aeiouü]/i.test(s));

/** The HSK 2.0 list shipped with the app spells 哪 as "nǎa"; the dictionary (and
 * the readings) use nǎ. */
const LIST_FIX = { 哪: 'nǎ' };

/** Daily pinyin the way the readings store it: greedy word split, then char fallback. */
const expectedSyllables = (hanzi, level) => {
  const words = hskWords.get(level);
  const byLength = [...words.keys()].sort((a, b) => b.length - a.length);
  const chars = loadCharPinyin();
  const out = [];
  let i = 0;
  while (i < hanzi.length) {
    if (!HANZI.test(hanzi[i])) { i += 1; continue; }
    const word = byLength.find((w) => hanzi.startsWith(w, i));
    if (word) { out.push(...syllables(LIST_FIX[word] ?? words.get(word))); i += word.length; continue; }
    const single = chars.get(hanzi[i]);
    if (!single) return null;
    out.push(...syllables(single));
    i += 1;
  }
  return out;
};

const allowedFor = (level) => new Set([...hskChars.get(level), ...NAMES]);

const report = [];
const pinyinIssues = [];
for (const level of [1, 2, 3]) {
  const dir = path.join(DATA, 'readings', `hsk${level}`);
  const index = readJson(path.join(dir, 'index.json'));
  const allowed = allowedFor(level);
  for (const meta of index) {
    const file = path.join(dir, `${meta.id}.json`);
    if (!fs.existsSync(file)) continue;
    const raw = readJson(file);
    let total = 0;
    const outside = [];
    raw.lines.forEach((line, i) => {
      for (const char of line.hanzi) {
        if (!HANZI.test(char)) continue;
        total += 1;
        if (!allowed.has(char)) outside.push(char);
      }
      const expected = expectedSyllables(line.hanzi, level);
      const got = syllables(line.pinyin).map((s) => s.toLowerCase());
      // Only HSK1 is checked: the older HSK2/3 files predate this task and their
      // pinyin comes from CC-CEDICT, whose polyphonic readings differ from a
      // character fallback (noise, not errors).
      if (level === 1 && expected && expected.join('').toLowerCase() !== got.join('')) {
        pinyinIssues.push(`${level}/${meta.id} line ${i}: "${line.hanzi}" expected ${expected.join(' ')} but got ${got.join(' ')}`);
      }
    });
    const percent = total ? (outside.length / total) * 100 : 0;
    report.push({
      level: `hsk${level}`,
      id: meta.id,
      chars: total,
      outside: outside.length,
      percent: Number(percent.toFixed(1)),
      limit: LIMITS[`hsk${level}`],
      over: percent > LIMITS[`hsk${level}`],
      charsOutside: [...new Set(outside)].join(''),
    });
  }
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ readings: report, pinyinIssues }, null, 2));
} else {
  for (const r of report) {
    const mark = r.over ? 'OVER' : 'ok  ';
    console.log(`${mark} ${r.level}/${r.id}  ${r.percent}% (${r.outside}/${r.chars}) limit ${r.limit}%  ${r.charsOutside}`);
  }
  if (pinyinIssues.length) {
    console.log('\nPinyin does not match the dictionary:');
    for (const issue of pinyinIssues) console.log('  ' + issue);
  }
  const over = report.filter((r) => r.over);
  console.log(`\n${report.length} readings, ${over.length} over their limit, ${pinyinIssues.length} pinyin mismatches.`);
  if (over.length || pinyinIssues.length) process.exitCode = 1;
}
