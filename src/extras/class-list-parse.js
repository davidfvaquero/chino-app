// Pure parser: text pasted by the user -> rows for the "Lista de clase" screen.
// No DOM, no network, no storage. Errors are i18n KEYS (class.err.*), never
// literal Spanish/English text; the UI translates them with t().
//
//   parseClassList(text, { lookup } = {}) -> { rows, counts: { ok, error, duplicate } }
//
// Row: { line, raw, ok, hanzi, pinyin, meaning, filled, error, duplicate }
//
// Rules (minimal and explicit):
// - Blank lines and lines starting with '#' are ignored: they produce no row.
// - Separators, by priority: '|' if present, else tab, else ';'. Full-width
//   '｜', '；' and the ideographic space '　' are normalised first, then trim.
// - Fields: hanzi | pinyin | meaning. hanzi and pinyin are REQUIRED, meaning
//   is OPTIONAL (an empty meaning is valid as long as pinyin is valid); when
//   it is empty and lookup(hanzi) knows the word, the meaning is filled from
//   the dictionary and the row is marked `filled: true`.
// - Pinyin is always normalised to lowercase tone marks, single spaces between
//   syllables, with v / u: -> ü ("ni3 hao3" | "nǐ hǎo" -> "nǐ hǎo", "lv4" ->
//   "lǜ", tone 5/neutral loses its number). Conversion reuses src/pinyin.js;
//   validation uses the same (initial, final) grid as public/data/pinyin-chart
//   so garbage like "hola" is rejected instead of stored as pinyin.
// - The same hanzi with the same normalised reading twice in one list: the
//   first is ok, the rest are duplicate=true, ok=false, error='class.err.dup'.

import { pinyinToMarks } from '../pinyin.js';

// Valid finals per initial, copied from public/data/pinyin-chart.json's grid
// (syllables attested by CC-CEDICT). '' = zero-initial (a, e, er...). After
// j/q/x/y the umlaut is written u, but accept the literal ü spelling too.
const GRID = {
  '': 'a o e ai ei ao ou an en ang eng er',
  b: 'a o ai ei ao an en ang eng i ia ie iao ian in ing u',
  p: 'a o ai ei ao ou an en ang eng i ie iao ian in ing u',
  m: 'a o ai ei ao ou an en ang eng i ie iao iu ian in ing u',
  f: 'a o ei ou an en ang eng iao u',
  d: 'a e ai ei ao ou an en ang eng ong i ia ie iao iu ian ing u uo ui uan un',
  t: 'a e ai ei ao ou an ang eng ong i ie iao ian ing u uo ui uan un',
  n: 'a e ai ei ao ou an en ang eng ong i ie iao iu ian in iang ing u uo uan un ü üe',
  l: 'a e ai ei ao ou an ang eng ong i ia ie iao iu ian in iang ing u uo uan un ü üe',
  g: 'a e ai ei ao ou an en ang eng ong u ua uo uai ui uan un uang',
  k: 'a e ai ei ao ou an en ang eng ong u ua uo uai ui uan un uang',
  h: 'a e ai ei ao ou an en ang eng ong u ua uo uai ui uan un uang',
  j: 'i ia ie iao iu ian in iang ing iong u uan un ue ü üe üan ün',
  q: 'i ia ie iao iu ian in iang ing iong u uan un ue ü üe üan ün',
  x: 'i ia ie iao iu ian in iang ing iong u uan un ue ü üe üan ün',
  zh: 'a e ai ei ao ou an en ang eng ong i u ua uo uai ui uan un uang',
  ch: 'a e ai ao ou an en ang eng ong i u ua uo uai ui uan un uang',
  sh: 'a e ai ei ao ou an en ang eng ong i u ua uo uai ui uan un uang',
  r: 'e ao ou an en ang eng ong i u ua uo ui uan un',
  z: 'a e ai ei ao ou an en ang eng ong i u uo ui uan un',
  c: 'a e ai ao ou an en ang eng ong i u uo ui uan un',
  s: 'a e ai ao ou an en ang eng ong i u uo ui uan un',
  y: 'a o e ao ou an ang ong i in ing u uan un ue ü üe üan ün',
  w: 'a o ai ei an en ang eng u',
};

// Two-letter initials first, so "zhong" is zh+ong and not z+hong.
const INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's', 'y', 'w'];
const FINALS = new Map(Object.entries(GRID).map(([initial, finals]) => [initial, finals.split(' ')]));
const HAN = /\p{Script=Han}/u;
const TONE_MARK = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/;

// True when the toneless letters split cleanly into valid syllables, so
// "nihao" passes (ni+hao) while "hola" / "hello" do not.
function isPinyinWord(word) {
  if (!word) return false;
  const ok = new Array(word.length + 1).fill(false);
  ok[0] = true;
  for (let at = 0; at < word.length; at++) {
    if (!ok[at]) continue;
    for (const initial of INITIALS) {
      if (!word.startsWith(initial, at)) continue;
      const from = at + initial.length;
      for (const final of FINALS.get(initial)) {
        if (word.startsWith(final, from)) ok[from + final.length] = true;
      }
    }
  }
  return ok[word.length];
}

// Lowercase, NFC, v/u: -> ü, then every whitespace-separated token must be
// pinyin syllables plus at most one trailing tone number (a mark and a number
// on the same syllable is contradictory). Returns the normalised tone-mark
// string, or null when invalid.
function normalizePinyin(input) {
  const tokens = input
    .toLowerCase()
    .normalize('NFC')
    .replace(/u:/g, 'ü')
    .replace(/v/g, 'ü')
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return null;
  for (const token of tokens) {
    const numbered = token.match(/[1-5]$/);
    if (numbered && TONE_MARK.test(token)) return null;
    // Strip tone marks (macron, acute, caron, grave) but keep ü's diaeresis.
    const letters = token
      .replace(/[1-5]$/, '')
      .normalize('NFD')
      .replace(/[\u0300\u0301\u0304\u030c]/g, '')
      .normalize('NFC');
    if (!isPinyinWord(letters)) return null;
  }
  return pinyinToMarks(tokens.join(' '));
}

export function parseClassList(text, { lookup } = {}) {
  const rows = [];
  const counts = { ok: 0, error: 0, duplicate: 0 };
  const seen = new Set();

  String(text ?? '')
    .split(/\r\n|\n|\r/)
    .forEach((raw, index) => {
      const normalized = raw
        .replace(/｜/g, '|')
        .replace(/；/g, ';')
        .replace(/　/g, ' ')
        .trim();
      if (!normalized || normalized.startsWith('#')) return;

      const separator = normalized.includes('|') ? '|' : normalized.includes('\t') ? '\t' : ';';
      const fields = normalized.split(separator).map((field) => field.trim());
      const [hanzi = '', input = '', meaning = ''] = fields;

      const row = {
        line: index + 1,
        raw,
        ok: false,
        hanzi,
        pinyin: '',
        meaning,
        filled: false,
        error: null,
        duplicate: false,
      };

      if (fields.length < 2 || fields.length > 3) {
        row.error = 'class.err.fields';
      } else if (!HAN.test(hanzi)) {
        row.error = 'class.err.hanzi';
      } else {
        const pinyin = normalizePinyin(input);
        if (!pinyin) {
          row.error = 'class.err.pinyin';
        } else {
          row.pinyin = pinyin;
          if (!row.meaning && typeof lookup === 'function') {
            const found = lookup(hanzi);
            if (found && found.meaning) {
              row.meaning = found.meaning;
              row.filled = true;
            }
          }
          const key = `${hanzi}\u0000${pinyin}`;
          if (seen.has(key)) {
            row.duplicate = true;
            row.error = 'class.err.dup';
          } else {
            seen.add(key);
            row.ok = true;
          }
        }
      }

      counts[row.duplicate ? 'duplicate' : row.ok ? 'ok' : 'error']++;
      rows.push(row);
    });

  return { rows, counts };
}
