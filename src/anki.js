/**
 * anki.js — export/import of review cards in Anki's plain-text format.
 * Pure logic: no DOM. Persistence only through the storage API (src/storage.js)
 * via the deck in src/srs.js, so it runs in Node tests with an in-memory storage.
 *
 * File format (UTF-8, one card per line):
 *   #separator:tab
 *   #html:true
 *   #columns:Hanzi<TAB>Pinyin<TAB>Meaning<TAB>Example<TAB>Source<TAB>Tags
 *   你<TAB>nǐ<TAB>you<TAB><TAB>dict<TAB>hsk:1 detail:hsk1-lesson-01
 * A field containing TAB, a double quote or a line break is wrapped in "..."
 * with inner quotes doubled (""). & < > are written as HTML entities because
 * Anki reads fields as HTML; they are decoded again on import.
 *
 * Optional columns (accepted on import, never written by our export, so the
 * file stays Anki-compatible): ExamplePinyin, ExampleMeaning, Interval, Ease,
 * Reps, Lapses, DueEpochMs and Order. When the planning columns are present the
 * card is created as a review card (SM-2 state from src/srs.js); without them
 * it enters as new. `Order` (Anki's Key) fixes the study order of the new cards.
 *
 * Exports:
 *   ANKI_COLUMNS
 *   loadCards(db?, {source}?)        -> review-deck cards (optionally one source)
 *   sourcesOf(cards)                 -> sorted distinct source names
 *   exportCards(cards)               -> TSV string
 *   parseAnkiTsv(text)               -> { entries: [...], errors: [...] }
 *   previewImport(entries, db?)      -> { new, review, existing }
 *   importCards(entries, db?)        -> { added, review, skipped, ids }
 *   undoImport(ids, db?)            -> { removed, ids }   (only that batch)
 *   exportFilename(ts?)              -> 'chino-anki-YYYY-MM-DD.tsv'
 *
 * Ceilings (deliberate): a line break inside a field becomes a space; Meaning
 * is split on ';', so a ';' inside one definition comes back as two.
 */
import storage from './storage.js';
import { createDeck, makeCard, DEFAULT_EASE, MIN_EASE, DAY_MS } from './srs.js';
import { prettyPinyin } from './pinyin.js';
import { localDayKey } from './day.js';

export const ANKI_COLUMNS = ['Hanzi', 'Pinyin', 'Meaning', 'Example', 'Source', 'Tags'];
const HEADER = ['#separator:tab', '#html:true', `#columns:${ANKI_COLUMNS.join('\t')}`];
const SEPARATORS = { tab: '\t', comma: ',', semicolon: ';', pipe: '|', space: ' ' };

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeHtml = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
/** Import side: drop Anki's <br>/<b>… markup, then decode entities. */
const clean = (s) => unescapeHtml(s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).trim();

function cell(value) {
  const text = escapeHtml(String(value ?? '')).replace(/[\r\n]+/g, ' ');
  return /[\t"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Card record -> the six Anki columns (raw values, not yet escaped). */
function toRow(card) {
  const detail = card.sourceDetail ? String(card.sourceDetail).replace(/\s+/g, '-') : '';
  const tags = [];
  const hsk = String(card.sourceDetail ?? '').match(/hsk(\d)/i);
  if (hsk) tags.push(`hsk:${hsk[1]}`);
  if (detail) tags.push(`detail:${detail}`);
  return [
    card.hanzi ?? card.simp ?? '',
    prettyPinyin(card.pinyin || card.pinyinNumeric || ''),
    (card.english ?? card.defs ?? []).join('; '),
    card.example ?? '',
    card.source || 'unknown',
    tags.join(' '),
  ];
}

/** Split one line on `sep`, honouring "quoted" cells (with "" as an escaped quote). */
export function splitRow(line, sep) {
  const cells = [];
  let i = 0;
  for (;;) {
    let value = '';
    if (line[i] === '"') {
      i += 1;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') {
          value += '"';
          i += 2;
        } else if (line[i] === '"') {
          i += 1;
          break;
        } else {
          value += line[i];
          i += 1;
        }
      }
      while (i < line.length && line[i] !== sep) i += 1;
    } else {
      const next = line.indexOf(sep, i);
      const stop = next === -1 ? line.length : next;
      value = line.slice(i, stop);
      i = stop;
    }
    cells.push(value);
    if (i >= line.length) break;
    i += 1; // skip the separator
  }
  return cells;
}

/** Most frequent of tab ; , | in the line (tab wins ties and when none occur). */
export function detectSeparator(line) {
  const count = (ch) => line.split(ch).length - 1;
  const best = ['\t', ';', ',', '|'].reduce((a, b) => (count(b) > count(a) ? b : a));
  return count(best) ? best : '\t';
}

/** Export: header lines + one line per card. Empty list -> header only. */
export function exportCards(cards) {
  const rows = cards.map((card) => toRow(card).map(cell).join('\t'));
  return [...HEADER, ...rows].join('\n') + '\n';
}

/**
 * Parse Anki or app TSV/CSV text. Honours #separator:/#columns:, skips other
 * '#' directives and a header row (first cell "Hanzi"), and otherwise assumes
 * the default column order. Lines without a Hanzi are reported in `errors`.
 */
export function parseAnkiTsv(text) {
  const entries = [];
  const errors = [];
  let sep = null;
  let columns = null;

  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;

    if (line.startsWith('#')) {
      const [key, ...rest] = line.slice(1).split(':');
      const value = rest.join(':').trim();
      if (key.trim().toLowerCase() === 'separator') {
        sep = SEPARATORS[value.toLowerCase()] ?? (value.length === 1 ? value : sep);
      } else if (key.trim().toLowerCase() === 'columns') {
        columns = splitRow(value, sep ?? '\t').map((c) => c.trim());
      }
      return;
    }

    if (sep === null) sep = detectSeparator(line);
    const cells = splitRow(line, sep).map((c) => c.trim());
    if (cells[0].toLowerCase() === 'hanzi') {
      columns ??= cells; // header row
      return;
    }

    const names = (columns ?? ANKI_COLUMNS).map((c) => c.toLowerCase());
    const get = (name) => {
      const i = names.indexOf(name);
      return i === -1 ? '' : clean(cells[i] ?? '');
    };
    const hanzi = get('hanzi');
    if (!hanzi) {
      errors.push(`line ${index + 1}: no Hanzi`);
      return;
    }

    const num = (name) => {
      const raw = get(name);
      if (!raw) return null;
      const value = Number(raw.replace(',', '.'));
      return Number.isFinite(value) ? value : null;
    };
    const interval = num('interval');
    const ease = num('ease');
    const reps = num('reps');
    const lapses = num('lapses');
    const due = num('dueepochms');
    const order = num('order');
    const planning =
      interval !== null || ease !== null || reps !== null || lapses !== null || (due !== null && due >= 1e11)
        ? {
            interval: Math.max(0, interval ?? 0),
            ease: Math.max(MIN_EASE, ease ?? DEFAULT_EASE),
            reps: Math.max(0, Math.round(reps ?? 0)),
            lapses: Math.max(0, Math.round(lapses ?? 0)),
            due: due !== null && due > 0 ? due : null,
          }
        : null;

    const tags = get('tags').split(/\s+/);
    const detail = tags.find((t) => t.startsWith('detail:'))?.slice('detail:'.length);
    const hsk = tags.map((t) => t.match(/^hsk:?(\d)$/i)).find(Boolean);
    entries.push({
      hanzi,
      pinyin: prettyPinyin(get('pinyin')),
      english: get('meaning').split(';').map((s) => s.trim()).filter(Boolean),
      example: get('example'),
      examplePinyin: get('examplepinyin'),
      exampleMeaning: get('examplemeaning'),
      source: get('source') || 'anki',
      sourceDetail: detail || (hsk ? `hsk${hsk[1]}` : null),
      planning,
      order: order !== null ? Math.round(order) : null,
    });
  });

  return { entries, errors };
}

/** Review-deck cards, optionally only those of one source. */
export async function loadCards(db = storage, { source } = {}) {
  const cards = await createDeck(db).listCards();
  return source ? cards.filter((card) => (card.source || 'unknown') === source) : cards;
}

export function sourcesOf(cards) {
  return [...new Set(cards.map((card) => card.source || 'unknown'))].sort();
}

/**
 * Dedup key: same hanzi AND same reading. The tones are kept, so 好 hǎo and
 * 好 hào stay two different cards (了 le and 了 liǎo already did); a row
 * without pinyin matches any reading of the same hanzi instead of guessing.
 */
const readingKey = (pinyin) => prettyPinyin(String(pinyin ?? '')).toLowerCase().replace(/\s+/g, ' ').trim();
const entryKey = (hanzi, pinyin) => {
  const reading = readingKey(pinyin);
  return `${hanzi}\u0000${reading}`;
};

/** One identity decision shared by the preview and the write. */
function identityOf(cards) {
  const exact = new Set();
  const hanzi = new Set();
  const noReading = new Set();
  const add = (word, reading) => {
    if (!word) return;
    hanzi.add(word);
    if (reading) exact.add(entryKey(word, reading));
    else noReading.add(word);
  };
  for (const card of cards) add(card.hanzi ?? card.simp, card.pinyin || card.pinyinNumeric);
  return {
    has(entry) {
      const word = entry.hanzi;
      if (!word) return false;
      const reading = readingKey(entry.pinyin);
      if (!reading) return hanzi.has(word);
      return exact.has(entryKey(word, reading)) || noReading.has(word);
    },
    add(entry) {
      add(entry.hanzi, entry.pinyin);
    },
  };
}

/** Splits entries into new ones and already-known ones (by hanzi + reading). */
async function planImport(entries, db) {
  const known = identityOf(await loadCards(db));
  const fresh = [];
  let existing = 0;
  for (const entry of entries) {
    if (known.has(entry)) existing += 1;
    else {
      known.add(entry);
      fresh.push(entry);
    }
  }
  return { fresh, existing };
}

export async function previewImport(entries, db = storage) {
  const { fresh, existing } = await planImport(entries, db);
  const review = fresh.filter((entry) => entry.planning).length;
  return { new: fresh.length - review, review, existing };
}

/**
 * Applies the planning/example columns to a freshly created card: a TSV row
 * with Interval/Ease/... becomes a card already on the SM-2 ladder, the rest
 * stay new. New cards get a `due` ordered by `Order` (Anki's Key) so the daily
 * new-card cap introduces them in the deck's own study order.
 */
function importPatch(entry, card, now, newestOrder) {
  const patch = {};
  if (entry.example) patch.example = entry.example;
  if (entry.examplePinyin) patch.examplePinyin = entry.examplePinyin;
  if (entry.exampleMeaning) patch.exampleMeaning = entry.exampleMeaning;
  if (entry.order !== null && entry.order !== undefined) patch.order = entry.order;

  const planning = entry.planning;
  if (planning) {
    const interval = Math.max(0, planning.interval);
    const due = planning.due ?? now;
    // Last review = due minus the interval, always before today: imported
    // review cards must not eat today's allowance of new cards.
    const lastReviewed = Math.min(due - interval * DAY_MS, now - DAY_MS);
    Object.assign(patch, {
      learning: false,
      interval,
      ease: Math.max(MIN_EASE, planning.ease),
      reps: planning.reps,
      lapses: planning.lapses,
      due,
      reviews: planning.reps,
      firstReviewedAt: lastReviewed,
      lastReviewed,
    });
  } else if (entry.order !== null && entry.order !== undefined) {
    // New card: all of them due now, ordered by Key so the queue starts with
    // the first positions Refold teaches.
    patch.due = now + (entry.order - newestOrder) * 1000;
  }
  return patch;
}

/**
 * Writes the fresh entries. It uses the same `planImport` decision as the
 * preview (`identityOf`), so the announced count and the real inserts cannot
 * disagree, and a different reading of the same hanzi is never dropped.
 */
export async function importCards(entries, db = storage, { now = Date.now() } = {}) {
  const { fresh } = await planImport(entries, db);
  const newestOrder = Math.max(0, ...fresh.map((entry) => (entry.order ?? 0)));
  let added = 0;
  let addedReview = 0;
  const ids = [];
  for (const entry of fresh) {
    const card = makeCard(entry, now);
    const patch = importPatch(entry, card, now, newestOrder);
    await db.set('srs', card.id, Object.keys(patch).length ? { ...card, ...patch } : card);
    ids.push(card.id);
    if (entry.planning) addedReview += 1;
    added += 1;
  }
  // `ids` is the batch this call actually wrote: undo removes exactly those,
  // never every card that happens to share the TSV's Source column.
  return { added, review: addedReview, skipped: entries.length - added, ids };
}

/**
 * Undo one import batch: removes the cards created by that call, by id.
 * Cards of the same source that existed before (with their progress) stay.
 */
export async function undoImport(ids, db = storage) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  let removed = 0;
  for (const id of list) {
    if ((await db.get('srs', id)) == null) continue;
    await db.remove('srs', id);
    removed += 1;
  }
  return { removed, ids: list };
}

export function exportFilename(ts = Date.now()) {
  return `chino-anki-${localDayKey(new Date(ts))}.tsv`;
}
