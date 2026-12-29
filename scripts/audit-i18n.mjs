#!/usr/bin/env node
/**
 * scripts/audit-i18n.mjs — reproducible i18n inventory (dev tool, no app deps).
 *
 * Three independent sections, each usable on its own:
 *
 *   --locales   compare src/locales/{es,en}.json and the es.d/en.d shards
 *               with the en originals: missing keys, empty strings, strings identical in
 *               both languages (a likely untranslated copy), TODO markers and
 *               {placeholders} that do not match between languages.
 *   --code      scan src/**\/*.js for literal UI text written by hand outside
 *               t(): strings passed to text:, textContent, placeholder,
 *               aria-label, title, alt, notice()/toast() and thrown errors.
 *               Justified exceptions (hanzi, pinyin, proper names, codes) live
 *               in EXCEPTIONS below, each with a one-line reason.
 *   --content   count study content with no translation in public/data/es/**
 *               (a field still identical to the English original), per area.
 *   --browser <dir>  walk every route in a real browser at 390x844 and
 *               1280x800 in `es` and `en`: wrong-language visible text,
 *               untranslated keys on screen, controls with no accessible name,
 *               document <title> and lang. Needs a build dir and puppeteer:
 *                 OUT_DIR=/tmp/chino-i18n npm run build
 *                 node scripts/audit-i18n.mjs --browser /tmp/chino-i18n
 *
 * Exit code: 0 = clean, 1 = findings. `--json <file>` writes the full report.
 *
 * The locales and code sections are exported so tests/i18n-audit.test.mjs can
 * fail the build if a key or a literal text comes back.
 */
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOCALES = path.join(ROOT, 'src/locales');
const SRC = path.join(ROOT, 'src');
const DATA = path.join(ROOT, 'public/data');

/* ------------------------------------------------------------- locales -- */

/** Flat map of dotted key -> leaf value. */
export function leafEntries(obj, parents = []) {
  const out = new Map();
  for (const [part, value] of Object.entries(obj ?? {})) {
    const key = [...parents, part];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of leafEntries(value, key)) out.set(k, v);
    } else {
      out.set(key.join('.'), value);
    }
  }
  return out;
}

/** Reads `<code>.json` + every `<code>.d/*.json`, keyed by file name. */
async function readShards(code) {
  const dir = path.join(LOCALES, `${code}.d`);
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  const shards = new Map();
  shards.set(`${code}.json`, JSON.parse(await readFile(path.join(LOCALES, `${code}.json`), 'utf8')));
  for (const name of names) {
    shards.set(`${code}.d/${name}`, JSON.parse(await readFile(path.join(dir, name), 'utf8')));
  }
  return shards;
}

/** Two translations may legitimately be identical: names, brands, codes. */
const IDENTICAL_ALLOWED = new Map([
  ['dict.licenceName', 'licence name (CC BY-SA 4.0)'],
  ['settings.credits.licenceName', 'licence name (CC BY-SA 4.0)'],
  ['settings.credits.licenceFile', 'file name (LICENSE)'],
  ['exam.level', 'HSK is a proper name'],
  ['hanziDia.hsk', 'HSK is a proper name'],
  ['placement.level', 'HSK is a proper name'],
  ['placement.pre', 'pre-HSK 1 is the name of the level'],
  ['settings.hskVersion.v20', 'HSK version name'],
  ['hanziDia.solo', '"Solo" is the same word in Spanish'],
  ['settings.fontScale.small', '"Normal" is the same word in Spanish'],
  ['palabra.radical', '"Radical" is the same word in Spanish'],
  ['palabra.radicalNoPinyin', '"Radical" is the same word in Spanish'],
  ['radicals.radical', '"Radical" is the same word in Spanish'],
  ['reviewFilter.source.anki', 'Anki is a proper name'],
  ['review.interval.minutes', 'short unit (min)'],
  ['review.interval.hours', 'short unit (h)'],
  ['stats.chart.bar', 'short unit (min)'],
  ['settings.pinyin.quickState', 'Pinyin is a proper name'],
  ['strokesSheet.types.horizontal', '"horizontal" is the same word in Spanish'],
  ['strokesSheet.types.vertical', '"vertical" is the same word in Spanish'],
  ['toneTrainer.toneChoice', 'syllable and tone, no words'],
  ['nav.extras', '"Extras" is the same word in Spanish'],
  ['profile.storageEngine', 'driver id, no words'],
  ['account.methodGoogle', 'Google is a proper name'],
  ['anki.package.mapPinyin', 'Pinyin is a proper name'],
  ['paste.togglePinyin', 'Pinyin is a proper name'],
  ['read.togglePinyin', 'Pinyin is a proper name'],
  ['settings.pinyin.quick', 'Pinyin is a proper name'],
  ['settings.credits.sourceName', 'CC-CEDICT is a proper name'],
  ['hubs.extras.groups.anki', 'Anki is a proper name'],
  ['dialogues.level.hsk1', 'HSK level name'],
  ['dialogues.level.hsk2', 'HSK level name'],
  ['dialogues.level.hsk3', 'HSK level name'],
  ['home.level.hsk1', 'HSK level name'],
  ['hsk2.level', 'HSK level name'],
  ['hsk3.level', 'HSK level name'],
  ['hsk4.level', 'HSK level name'],
  ['app.title', 'brand name (Chino)'],
  ['app.short_name', 'brand name (Chino)'],
  ['tones.vocabulary.pinyinLabel', 'Pinyin is a proper name'],
]);

export const TODO_MARKER = /\b(TODO|FIXME|XXX|PENDIENTE|TRANSLATE|traducir)\b/;

/** Every finding is a plain object so the report can be JSON-dumped. */
export async function auditLocales() {
  const enShards = await readShards('en');
  const esShards = await readShards('es');
  const findings = { missingInEs: [], missingInEn: [], empty: [], identical: [], todo: [], placeholders: [] };
  const pairs = [...enShards.keys()].map((name) => [name, name.replace(/^en/, 'es')]);
  for (const name of esShards.keys()) {
    const counterpart = name.replace(/^es/, 'en');
    if (!enShards.has(counterpart)) pairs.push([counterpart, name]);
  }

  for (const [name, esName] of pairs.sort((a, b) => a[0].localeCompare(b[0]))) {
    const en = enShards.has(name) ? leafEntries(enShards.get(name)) : new Map();
    const es = esShards.has(esName) ? leafEntries(esShards.get(esName)) : new Map();
    for (const key of en.keys()) if (!es.has(key)) findings.missingInEs.push({ file: esName, key });
    for (const key of es.keys()) if (!en.has(key)) findings.missingInEn.push({ file: name, key });

    for (const [key, value] of [...es, ...en]) {
      if (typeof value !== 'string') continue;
      if (!value.trim()) findings.empty.push({ file: esName, key });
      if (TODO_MARKER.test(value)) findings.todo.push({ file: esName, key, value });
    }

    for (const [key, value] of es) {
      const original = en.get(key);
      if (typeof value !== 'string' || typeof original !== 'string') continue;
      const a = value.match(/\{[^{}]*\}/g) ?? [];
      const b = original.match(/\{[^{}]*\}/g) ?? [];
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        findings.placeholders.push({ file: esName, key, en: b.join(' '), es: a.join(' ') });
      }
      if (
        value === original &&
        value.length >= 3 &&
        /[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(value) &&
        !IDENTICAL_ALLOWED.has(key)
      ) {
        findings.identical.push({ file: esName, key, value });
      }
    }
  }
  return findings;
}

/* ---------------------------------------------------------------- code -- */

/**
 * Literal UI strings this task deliberately keeps in code. Each entry says why;
 * `tests/i18n-audit.test.mjs` fails on anything not listed, so a new literal
 * forces a decision instead of slipping through.
 */
export const EXCEPTIONS = [
  // Hanzi/pinyin examples and the wownero of the tone trainer's generated words.
  { match: /^[\u3400-\u9fff\s，。！？、：；「」（）]+$/, why: 'hanzi sample text' },
  { match: /^[\s·,.;:!?()\-–/]+$/, why: 'punctuation only' },
  { match: /^HSK\s*\d*$/, why: 'HSK is a proper name' },
  { match: /^(Anki|Google|Supabase|Tatoeba|CC-CEDICT|OpenCC|Azure|GitHub|PDF|CSV|TSV|APKG|JSON|ZIP|PNG|URL|ID|OK)$/, why: 'proper name / technical acronym' },
  { match: /^(zh-CN|zh|en|es|UTF-8|application\/[a-z+]+|image\/[a-z+]+)$/, why: 'language or MIME code' },
  { match: /^[\w.-]+\.(json|js|mjs|apkg|csv|tsv|txt|webmanifest|png|woff2)$/, why: 'file name' },
  { match: /^#[0-9a-fA-F]{3,8}$/, why: 'colour' },
  { match: /^[a-z0-9-]+$/, why: 'slug / class / id / attribute value' },
  { match: /^[-+]?\d+(\.\d+)?(%|px|ms|s)?$/, why: 'number/unit only' },
  { match: /^\d{4}-\d{2}-\d{2}/, why: 'ISO date' },
  { match: /^[{}%$\s]+$/, why: 'format string fragments' },
];

/** Attributes/props that end up on screen. */
const SINKS = [
  { name: 'text', re: /\btext:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'textContent', re: /\.textContent\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'innerHTML', re: /\.innerHTML\s*=\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'placeholder', re: /\bplaceholder:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'aria-label', re: /['"]aria-label['"]\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'title', re: /\btitle:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'alt', re: /\balt:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'notice', re: /\b(?:notice|toast|alert)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
  { name: 'error', re: /new Error\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g },
];

/** Set when a sink matches but the text cannot be a UI label. */
const CODEISH = /^[a-z]+(\.[a-z0-9]+)+$|^\.[a-z]|^[a-z]+_[a-z_]+$|^[A-Z_]{3,}$/;
/** A dotted lowerCamel key such as `achievements.unlockedToast`. */
const KEYLIKE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/;

export async function listSourceFiles(dir = SRC) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'locales') continue; // the dictionaries themselves
      out.push(...(await listSourceFiles(full)));
    } else if (/\.(js|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * Literal UI text found in the source, minus justified exceptions.
 *
 * Strings composed with t() (`text: `${t('a')}: ${x}``) are fine and skipped.
 * `new Error(...)` is classified as `devErrors`: those messages are logged, not
 * rendered; what a user reads on an error goes through t() or an error_code
 * map and is caught by the DOM sinks above.
 */
export async function auditCode() {
  const hits = [];
  const allowed = [];
  const devErrors = [];
  for (const file of await listSourceFiles()) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('//')) return; // comments
      for (const sink of SINKS) {
        sink.re.lastIndex = 0;
        let m;
        while ((m = sink.re.exec(line))) {
          const value = m[2];
          const entry = { file: path.relative(ROOT, file), line: i + 1, sink: sink.name, value };
          if (/\bt\(/.test(value) || value.includes('${')) {
            allowed.push({ ...entry, why: 'composed with t() or a variable' });
            continue;
          }
          if (KEYLIKE.test(value)) {
            allowed.push({ ...entry, why: 'i18n key, not text' });
            continue;
          }
          const why = EXCEPTIONS.find((e) => e.match.test(value))?.why;
          if (why) allowed.push({ ...entry, why });
          else if (sink.name === 'error') devErrors.push(entry);
          else if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]/.test(value) && !CODEISH.test(value)) hits.push(entry);
        }
      }
    });
  }
  return { hits, allowed, devErrors };
}

/* ------------------------------------------------------------- content -- */

/** Fields that must carry a translation (everything else is hanzi/pinyin/id). */
const TRANSLATABLE = /^(english|en|translation|translations|meaning|definition|definitions|text|title|description|gloss|note|hint|explanation|excerpt|question|answer_en|prompt|caption)$/i;

async function walk(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, base, out);
    else if (entry.name.endsWith('.json')) out.push(path.relative(base, full));
  }
  return out;
}

/**
 * Counts untranslated translatable strings, per content area.
 *
 * "Untranslated" = the Spanish file still holds the English text. A one-word
 * identical string is counted as a `cognate` (hospital, color, panda…), not as
 * a gap: it is the same word in Spanish. A multi-word identical string is a
 * `phrase` and is a real gap unless it is a proper name.
 */
export async function auditContent() {
  const esRoot = path.join(DATA, 'es');
  const files = await walk(esRoot);
  const areas = new Map();
  const examples = [];
  const stats = (area) => {
    const s = areas.get(area) ?? { area, files: 0, strings: 0, phrases: 0, cognates: 0 };
    areas.set(area, s);
    return s;
  };
  for (const rel of files) {
    if (rel === 'files.json') continue;
    const area = rel.split(path.sep)[0];
    const enPath = path.join(DATA, rel);
    if (!existsSync(enPath)) continue;
    const es = JSON.parse(await readFile(path.join(esRoot, rel), 'utf8'));
    const en = JSON.parse(await readFile(enPath, 'utf8'));
    const stat0 = stats(area);
    stat0.files++;
    const visit = (a, b, key = '') => {
      if (typeof a === 'string') {
        if (!TRANSLATABLE.test(key)) return;
        if (!/[A-Za-z]/.test(a)) return; // hanzi-only or punctuation
        stat0.strings++;
        if (typeof b !== 'string' || a !== b) return;
        if (/\s/.test(a.trim())) {
          stat0.phrases++;
          if (examples.length < 60) examples.push({ area, file: rel, text: a.slice(0, 90) });
        } else {
          stat0.cognates++;
        }
        return;
      }
      if (Array.isArray(a)) {
        a.forEach((v, i) => visit(v, Array.isArray(b) ? b[i] : undefined, key));
        return;
      }
      if (a && typeof a === 'object') {
        for (const [k, v] of Object.entries(a)) visit(v, b?.[k], k);
      }
    };
    visit(es, en);
  }
  // Dictionary: the Spanish shards hold { id, defs } and the English ones the
  // full entry, so the comparison is by id. Same cognate/phrase split.
  const dictEs = path.join(DATA, 'es/dict');
  const dictEn = path.join(DATA, 'dict');
  if (existsSync(dictEs) && existsSync(dictEn)) {
    const stat0 = stats('dict');
    for (const rel of (await walk(dictEs)).filter((n) => n.endsWith('.json'))) {
      const enPath = path.join(dictEn, rel);
      if (!existsSync(enPath)) continue;
      stat0.files++;
      const es = JSON.parse(await readFile(path.join(dictEs, rel), 'utf8'));
      const en = JSON.parse(await readFile(enPath, 'utf8'));
      const byId = new Map((Array.isArray(en) ? en : Object.values(en)).map((e) => [e.id ?? e.hanzi, e]));
      for (const e of Array.isArray(es) ? es : Object.values(es)) {
        const list = e.defs ?? e.definitions ?? (e.english ? [e.english] : []);
        const original = byId.get(e.id ?? e.hanzi);
        const origDefs = original?.defs ?? original?.definitions ?? (original?.english ? [original.english] : []);
        for (let i = 0; i < list.length; i++) {
          if (!/[A-Za-z]{3}/.test(list[i])) continue;
          stat0.strings++;
          if (list[i] !== origDefs[i]) continue;
          if (/\s/.test(list[i].trim())) stat0.phrases++;
          else stat0.cognates++;
        }
      }
    }
  }
  const areasList = [...areas.values()].sort((a, b) => b.phrases - a.phrases);
  const phraseExamples = examples.filter((e) => /\s/.test(e.text.trim()));
  return { areas: areasList, examplePhrases: phraseExamples.slice(0, 30) };
}

/* ------------------------------------------------------------- browser -- */

/**
 * Routes the browser walk visits. `expect` is the selector that proves the
 * screen rendered; missing optional content is reported as SKIP, not failed.
 */
export const ROUTES = [
  { name: 'entry gate', hash: '#/', expect: '.login', gateOnly: true },
  { name: 'home', hash: '#/', expect: '.home' },
  { name: 'dictionary', hash: '#/dictionary', expect: '.dict-search', steps: [{ fill: '.dict-search input', value: '你' }] },
  { name: 'dictionary results', hash: '#/dictionary', expect: '.dict-row', steps: [{ fill: '.dict-search input', value: '你' }] },
  { name: 'review', hash: '#/review', expect: '.review, .review-empty, .card' },
  { name: 'learn hub', hash: '#/learn', expect: '.menu' },
  { name: 'learn lessons', hash: '#/learn/lessons', expect: '.menu, .lesson-list' },
  { name: 'lesson', hash: '#/learn/lessons/hsk1-01', expect: '.lesson-intro, .lesson-vocabulary' },
  { name: 'tones', hash: '#/learn/tones', expect: '.tones, .card' },
  { name: 'tone pairs', hash: '#/learn/tone-pairs', expect: '.tone-pair, .tones, .card' },
  { name: 'tone trainer', hash: '#/learn/tone-trainer', expect: '.tt, .card' },
  { name: 'pinyin chart', hash: '#/learn/pinyin-chart', expect: '.pinyinchart' },
  { name: 'strokes', hash: '#/learn/strokes', expect: '.strokes' },
  { name: 'strokes sheet', hash: '#/learn/strokes/妈妈', expect: '.sheet-card' },
  { name: 'sentences', hash: '#/learn/sentences', expect: '.sentence-card, .card' },
  { name: 'themes', hash: '#/learn/themes/theme-01', expect: '.theme-row' },
  { name: 'grammar', hash: '#/learn/grammar/shi', expect: '.gram-example' },
  { name: 'dialogues', hash: '#/learn/dialogues', expect: '.dialogue, .card' },
  { name: 'readings', hash: '#/read', expect: '.line, .menu' },
  { name: 'reading', hash: '#/read/reading-01', expect: '.line', optional: true },
  { name: 'radicals', hash: '#/learn/radicals', expect: '.radicals' },
  { name: 'games', hash: '#/learn/games', expect: '.games-hub' },
  { name: 'game matching', hash: '#/learn/games/matching', expect: '.matching' },
  { name: 'game timed', hash: '#/learn/games/timed', expect: '.timed' },
  { name: 'dictation', hash: '#/learn/dictation', expect: '.card' },
  { name: 'typing', hash: '#/learn/typing', expect: '.typing' },
  { name: 'hardwords', hash: '#/learn/hardwords', expect: '.card' },
  { name: 'palabra', hash: '#/learn/palabra', expect: '.palabra, .card' },
  { name: 'plan', hash: '#/learn/plan', expect: '.card' },
  { name: 'placement', hash: '#/learn/placement', expect: '.card' },
  { name: 'exam', hash: '#/learn/exam', expect: '.card' },
  { name: 'hsk lists', hash: '#/learn/hsk-lists', expect: '.hsk' },
  { name: 'session', hash: '#/learn/session', expect: '.card' },
  { name: 'more hub', hash: '#/extras', expect: '.menu' },
  { name: 'anki', hash: '#/extras/anki', expect: '.anki, .card' },
  { name: 'account', hash: '#/extras/account', expect: '.card' },
  { name: 'settings', hash: '#/extras/settings', expect: '.card' },
  { name: 'backup', hash: '#/extras/backup', expect: '.card' },
  { name: 'stats', hash: '#/extras/stats', expect: '.card' },
  { name: 'progress', hash: '#/extras/progress', expect: '.card' },
  { name: 'achievements', hash: '#/extras/achievements', expect: '.achievements' },
  { name: 'profile', hash: '#/extras/profile', expect: '.card' },
  { name: 'draw', hash: '#/extras/draw', expect: '.draw-wrap' },
  { name: 'pronounce', hash: '#/extras/pronounce', expect: '.card' },
  { name: 'paste', hash: '#/extras/paste', expect: '.paste-wrap' },
  { name: 'worksheet', hash: '#/extras/worksheet', expect: '.worksheet' },
  { name: 'errors', hash: '#/nope/missing', expect: '#screen' },
];

/** Frequent words that betray the wrong language on screen. */
const EN_WORDS = /\b(the|and|your|with|from|this|that|you|will|have|more|learn|review|settings|backup|account|sign|search|clear|close|next|previous|start|practice|lesson|word|card|days?|streak|today|answer|question|correct|wrong|tonight)\b/gi;
const ES_WORDS = /\b(el|la|los|las|que|para|con|una|del|por|más|aquí|ahora|repasar|lección|tarjeta|pregunta|respuesta|correcto|incorrecto|ajustes|copia|hoy|días|racha|aprender|palabra|buscar|cerrar|siguiente|empezar|práctica)\b/gi;

/** Runs in the page: collects wrong-language text and unnamed controls. */
export const PAGE_CHECK = `(function(locale){
  const out = { lang: document.documentElement.lang, title: document.title, keys: [], wrong: [], unnamed: [] };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const skip = (el) => el.closest('.hanzi, .pinyin, [lang="zh"], [data-lang="zh"], script, style, code, pre, select, textarea');
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const wrong = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = (n.nodeValue || '').trim();
    if (text.length < 3 || skip(n.parentElement)) continue;
    const el = n.parentElement;
    if (!el || !visible(el)) continue;
    if (/^[a-z][a-zA-Z0-9_.]*\\.[a-z][a-zA-Z0-9_.]*$/.test(text)) out.keys.push(text);
    const words = locale === 'es' ? text.match(/(?:the|and|your|with|from|this|that|you|will|have|more|learn|review|settings|backup|account|sign in|search|clear|close|next|previous|start|practice|lesson|word|card|streak|today|answer|question|correct|wrong|tonight)\\b/gi) : text.match(/(?:el|la|los|las|que|para|con|una|del|por|más|aquí|ahora|repasar|lección|tarjeta|pregunta|respuesta|correcto|incorrecto|ajustes|copia|hoy|días|racha|aprender|palabra|buscar|cerrar|siguiente|empezar|práctica)\\b/gi);
    if (words && words.length >= 2) wrong.push({ text: text.slice(0, 120), words: [...new Set(words.map((w) => w.toLowerCase()))] });
  }
  out.wrong = wrong.slice(0, 12);
  const name = (el) => (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
  for (const el of document.querySelectorAll('button, a[href], [role="button"]')) {
    if (!visible(el)) continue;
    const hasImageAlt = el.querySelector('img[alt]:not([alt=""])') || el.querySelector('svg title');
    if (!name(el) && !hasImageAlt) out.unnamed.push(el.outerHTML.slice(0, 120));
  }
  return out;
})`;

async function startServer(dir) {
  const { spawn } = await import('node:child_process');
  const server = spawn('node', [path.join(ROOT, 'scripts/serve.mjs'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let port = null;
  server.stdout.on('data', (d) => {
    const m = d.toString().match(/http:\/\/localhost:(\d+)/);
    if (m) port = m[1];
  });
  for (let i = 0; i < 60 && !port; i++) await new Promise((r) => setTimeout(r, 100));
  if (!port) throw new Error('serve.mjs did not report a port');
  return { server, base: `http://localhost:${port}` };
}

const CHROME = [
  process.env.CHROME_BIN,
  '/home/homelab/.hermes/tools/chromium-1208/chrome-linux64/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean).find((p) => existsSync(p));

export async function auditBrowser(dir) {
  const { default: puppeteer } = await import('puppeteer');
  const { server, base } = await startServer(dir);
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const findings = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const widths = process.env.AUDIT_WIDTH
    ? [[Number(process.env.AUDIT_WIDTH), process.env.AUDIT_WIDTH === '390' ? 844 : 800]]
    : [[390, 844], [1280, 800]];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (err) => findings.push({ status: 'FAIL', route: 'console', locale: '-', width: 0, notes: [`pageerror: ${err.message}`] }));
    for (const locale of ['es', 'en']) {
      for (const [width, height] of widths) {
        await page.setViewport({ width, height, deviceScaleFactor: 1 });
        for (const route of ROUTES) {
          const record = { locale, width, route: route.name, status: 'OK', notes: [] };
          try {
            // The entry gate only exists until "continue without an account" is
            // chosen: forget that choice before auditing it, so it is checked
            // in both languages and at both sizes.
            if (route.gateOnly) {
              await page.goto(`${base}/#/`, { waitUntil: 'domcontentloaded' });
              await page.waitForFunction('document.documentElement.dataset.ready === "true"', { timeout: 8000 });
              await page.evaluate(async () => {
                const { GUEST_KEY } = await import('./src/sync/client.js');
                const storage = (await import('./src/storage.js')).default;
                await storage.remove('meta', GUEST_KEY);
              });
              await page.reload({ waitUntil: 'domcontentloaded' });
              await page.waitForFunction('document.documentElement.dataset.ready === "true"', { timeout: 8000 });
            }
            await page.goto(`${base}/${route.hash}`, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction('document.documentElement.dataset.ready === "true"', { timeout: 8000 });
            // Pick the language the same way the app does (Settings writes it),
            // before the entry gate is dismissed so the gate itself is audited.
            await page.evaluate(async (code) => {
              const { setLocale } = await import('./src/i18n.js');
              const storage = (await import('./src/storage.js')).default;
              setLocale(code);
              await storage.set('settings', 'locale', code);
            }, locale);
            if (!route.gateOnly) {
              const gate = await page.$('.login-guest');
              if (gate) await gate.click();
              await page.waitForFunction(() => !document.body.dataset.auth || !!document.querySelector('#app-header')?.textContent?.trim(), { timeout: 6000 });
            }
            await page.evaluate(() => {
              const status = document.getElementById('app-status');
              if (status) { status.hidden = true; status.textContent = ''; }
            });
            if (route.steps) {
              for (const step of route.steps) {
                await page.evaluate(({ sel, value }) => {
                  const el = document.querySelector(sel);
                  if (!el) return;
                  el.value = value;
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                }, { sel: step.fill, value: step.value });
                await sleep(400);
              }
            }
            let found = true;
            if (route.expect) {
              try {
                await page.waitForSelector(route.expect, { timeout: route.optional ? 2500 : 5000 });
              } catch {
                found = false;
              }
            }
            if (!found) {
              record.status = route.optional ? 'SKIP' : 'FAIL';
              record.notes.push(`missing ${route.expect}`);
              findings.push(record);
              continue;
            }
            await sleep(250);
            const out = await page.evaluate(`${PAGE_CHECK}(${JSON.stringify(locale)})`);
            if (out.lang !== locale) record.notes.push(`html lang=${out.lang}`);
            if (!out.title || /^[a-z]+\.[a-z.]+$/.test(out.title)) record.notes.push(`title="${out.title}"`);
            if (out.keys.length) record.notes.push(`untranslated keys: ${out.keys.slice(0, 5).join(', ')}`);
            for (const w of out.wrong) record.notes.push(`text (${locale}): "${w.text}" [${w.words.join(',')}]`);
            for (const u of out.unnamed) record.notes.push(`unnamed control: ${u}`);
            if (record.notes.length) record.status = 'FAIL';
          } catch (err) {
            record.status = route.optional ? 'SKIP' : 'FAIL';
            let state = '';
            try {
              state = JSON.stringify(await page.evaluate(() => ({
                auth: document.body?.dataset?.auth ?? null,
                header: document.querySelector('#app-header')?.textContent ?? null,
                login: !!document.querySelector('.login'),
                ready: document.documentElement.dataset.ready ?? null,
                hash: location.hash,
              })));
            } catch { /* page gone */ }
            record.notes.push(`${String(err.message || err).slice(0, 140)} ${state}`);
          }
          if (record.status !== 'OK') findings.push(record);
        }
      }
    }
  } finally {
    await browser.close();
    server.kill();
  }
  return findings;
}

/* ----------------------------------------------------------------- cli -- */

function reportLocales(f) {
  const rows = [
    ['missing in es', f.missingInEs],
    ['missing in en', f.missingInEn],
    ['empty', f.empty],
    ['TODO markers', f.todo],
    ['placeholder mismatch', f.placeholders],
    ['identical es/en', f.identical],
  ];
  for (const [label, list] of rows) {
    console.log(`locales: ${list.length} ${label}`);
    for (const item of list.slice(0, 40)) console.log(`  - ${item.file} ${item.key}${item.value ? `: ${JSON.stringify(item.value).slice(0, 80)}` : ''}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name) => argv.includes(name);
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const jsonPath = arg('--json');
  const only = flag('--locales') || flag('--code') || flag('--content') || argv.includes('--browser');
  const report = {};
  let bad = 0;

  if (!only || flag('--locales')) {
    const f = await auditLocales();
    report.locales = f;
    reportLocales(f);
    bad += f.missingInEs.length + f.missingInEn.length + f.empty.length + f.todo.length + f.placeholders.length + f.identical.length;
  }
  if (!only || flag('--code')) {
    const { hits, allowed, devErrors } = await auditCode();
    report.code = { hits, allowed, devErrors };
    console.log(`code: ${hits.length} literal UI string(s) outside t() (${allowed.length} justified exception(s), ${devErrors.length} internal error message(s))`);
    for (const hit of hits) console.log(`  - ${hit.file}:${hit.line} ${hit.sink} "${hit.value}"`);
    bad += hits.length;
  }
  if (!only || flag('--content')) {
    const c = await auditContent();
    report.content = c;
    console.log('content: untranslated strings per area (phrases = real gaps, cognates = same word in both)');
    for (const a of c.areas) {
      console.log(`  - ${a.area}: ${a.phrases} phrase(s), ${a.cognates} cognate(s), ${a.strings} string(s), ${a.files} files`);
    }
  }
  if (argv.includes('--browser')) {
    const dir = arg('--browser');
    if (!dir) throw new Error('--browser needs a build/serve directory');
    const f = await auditBrowser(dir);
    report.browser = f;
    console.log(`browser: ${f.length} finding(s)`);
    for (const r of f) console.log(`  ${r.status} ${r.route} ${r.locale}@${r.width}: ${r.notes.join(' | ')}`);
    bad += f.filter((r) => r.status === 'FAIL').length;
  }
  if (jsonPath) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(jsonPath, JSON.stringify(report, null, 2));
    console.log(`report written to ${jsonPath}`);
  }
  process.exit(bad ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('audit-i18n error:', err);
    process.exit(2);
  });
}
