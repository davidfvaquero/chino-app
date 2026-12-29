/**
 * Anki export/import — pure logic with an in-memory storage. No browser.
 * Run: node --test tests/anki.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStorage, memoryDriver } from '../src/storage.js';
import { createDeck, isNewCard } from '../src/srs.js';
import { buildQueue, countNewToday } from '../src/review-queue.js';
import {
  ANKI_COLUMNS,
  detectSeparator,
  exportCards,
  exportFilename,
  importCards,
  loadCards,
  parseAnkiTsv,
  previewImport,
  sourcesOf,
  splitRow,
  undoImport,
} from '../src/anki.js';

const emptyDb = () => createStorage(memoryDriver());

/** Import summary without the internal id list, for readable assertions. */
const countsOf = ({ added, review, skipped }) => ({ added, review, skipped });

/** Seeds cards through the real deck API; `example` is written onto the record. */
async function seed(db, list) {
  const deck = createDeck(db);
  for (const { example, ...entry } of list) {
    const { card } = await deck.addToReview(entry);
    if (example) await db.set('srs', card.id, { ...card, example });
  }
}

/** The fields that must survive export -> import. */
const view = (cards) =>
  cards
    .map((c) => ({
      hanzi: c.hanzi,
      pinyin: c.pinyin,
      english: c.english,
      example: c.example ?? '',
      source: c.source,
      sourceDetail: c.sourceDetail ?? null,
    }))
    .sort((a, b) => a.hanzi.localeCompare(b.hanzi));

const SEED = [
  { hanzi: '你', pinyin: 'nǐ', english: ['you'], source: 'lesson', sourceDetail: 'hsk1-lesson-01', example: '你好吗？' },
  { hanzi: '好', pinyin: 'hǎo', english: ['good', 'well'], source: 'lesson', sourceDetail: 'hsk1-lesson-01' },
  { hanzi: '人', pinyin: 'rén', english: ['person', 'people'], source: 'dict', sourceDetail: null },
];

test('splitRow: quoted cells keep tabs, quotes and separators', () => {
  assert.deepEqual(splitRow('a\t"b\tc"\td', '\t'), ['a', 'b\tc', 'd']);
  assert.deepEqual(splitRow('"say ""hi"""\tx', '\t'), ['say "hi"', 'x']);
  assert.deepEqual(splitRow('这是"测试"\tx', '\t'), ['这是"测试"', 'x']); // unquoted quotes stay literal
  assert.deepEqual(splitRow('a\t', '\t'), ['a', '']);
});

test('detectSeparator: tab, semicolon, comma, default tab', () => {
  assert.equal(detectSeparator('a\tb,c'), '\t');
  assert.equal(detectSeparator('Hanzi;Pinyin;Meaning'), ';');
  assert.equal(detectSeparator('Hanzi,Pinyin,Meaning'), ',');
  assert.equal(detectSeparator('single'), '\t');
});

test('exportCards writes Anki headers and the six columns', () => {
  const tsv = exportCards([{ hanzi: '你', pinyin: 'nǐ', english: ['you'], source: 'dict', sourceDetail: 'hsk1-lesson-01' }]);
  const [sep, html, cols, row] = tsv.split('\n');
  assert.equal(sep, '#separator:tab');
  assert.equal(html, '#html:true');
  assert.equal(cols, `#columns:${ANKI_COLUMNS.join('\t')}`);
  assert.equal(row, '你\tnǐ\tyou\t\tdict\thsk:1 detail:hsk1-lesson-01');
  assert.ok(tsv.endsWith('\n'));
});

test('exportCards escapes HTML, newlines, tabs and quotes', () => {
  const tsv = exportCards([
    { hanzi: '人', pinyin: 'rén', english: ['a < b & c\nnext', 'say "hi"\tnow'], example: '', source: 'dict' },
  ]);
  const row = tsv.split('\n')[3];
  assert.equal(row, '人\trén\t"a &lt; b &amp; c next; say ""hi""\tnow"\t\tdict\t');
});

test('exportCards with no cards gives header only', () => {
  assert.equal(exportCards([]).split('\n').filter(Boolean).length, 3);
});

test('round trip: seed 3 cards, export, reimport into empty storage gives the same cards', async () => {
  const source = emptyDb();
  await seed(source, SEED);
  const before = view(await loadCards(source));
  assert.equal(before.length, 3);

  const tsv = exportCards(await loadCards(source));
  const parsed = parseAnkiTsv(tsv);
  assert.equal(parsed.errors.length, 0);

  const target = emptyDb();
  assert.deepEqual(await previewImport(parsed.entries, target), { new: 3, review: 0, existing: 0 });
  const written = await importCards(parsed.entries, target);
  assert.deepEqual(countsOf(written), { added: 3, review: 0, skipped: 0 });
  assert.equal(written.ids.length, 3);
  assert.deepEqual(view(await loadCards(target)), before);
});

test('round trip keeps tabs, quotes and HTML characters inside fields', async () => {
  const hard = '这是一个"测试"\t<b>R&D</b>';
  const source = emptyDb();
  await seed(source, [{ hanzi: '测试', pinyin: 'cè shì', english: ['quiz\tbreak', 'say "ok"'], source: 'dict', example: hard }]);
  const before = view(await loadCards(source));
  const parsed = parseAnkiTsv(exportCards(await loadCards(source)));
  assert.equal(parsed.errors.length, 0);
  const target = emptyDb();
  await importCards(parsed.entries, target);
  assert.deepEqual(view(await loadCards(target)), before);
  assert.equal((await loadCards(target))[0].example, hard);
});

test('duplicates: existing hanzi and repeats inside one file are skipped', async () => {
  const db = emptyDb();
  await seed(db, [{ hanzi: '你', pinyin: 'nǐ', english: ['you'], source: 'lesson' }]);
  const text = [
    '#separator:tab',
    '#columns:Hanzi\tPinyin\tMeaning',
    '你\tnǐ\tyou',
    '好\thǎo\tgood',
    '好\thǎo\tgood again',
  ].join('\n');
  const parsed = parseAnkiTsv(text);
  assert.deepEqual(await previewImport(parsed.entries, db), { new: 1, review: 0, existing: 2 });
  assert.deepEqual(countsOf(await importCards(parsed.entries, db)), { added: 1, review: 0, skipped: 2 });
  assert.equal((await loadCards(db)).length, 2);
  assert.deepEqual(countsOf(await importCards(parsed.entries, db)), { added: 0, review: 0, skipped: 3 });
});

test('duplicates: tones keep two readings apart, a row without pinyin matches the old card', async () => {
  const db = emptyDb();
  await seed(db, [{ hanzi: '好', pinyin: 'hǎo', english: ['good'], source: 'lesson' }]);
  const text = [
    '#separator:tab',
    '#columns:Hanzi\tPinyin\tMeaning',
    '好\thǎo\tgood again',
    '好\thào\tto like',
    '好\t\tno reading',
    '了\tle\tparticle',
    '了\tliǎo\tto finish',
  ].join('\n');
  const parsed = parseAnkiTsv(text);
  assert.equal(parsed.entries.length, 5);
  const preview = await previewImport(parsed.entries, db);
  // hǎo is a duplicate; hào is a new reading; the bare 好 is ambiguous -> duplicate.
  assert.deepEqual(preview, { new: 3, review: 0, existing: 2 });
  const written = await importCards(parsed.entries, db);
  assert.deepEqual(countsOf(written), { added: 3, review: 0, skipped: 2 });
  const readings = (await loadCards(db)).filter((card) => card.hanzi === '好').map((card) => card.pinyin).sort();
  assert.deepEqual(readings, ['hào', 'hǎo']);
  assert.equal((await loadCards(db)).length, 4);
});

test('one identity rule for both doors: the dictionary and the TSV agree', async () => {
  const text = [
    '#separator:tab',
    '#columns:Hanzi\tPinyin\tMeaning',
    '好\thǎo\tgood',
    '好\thào\tto like',
  ].join('\n');
  const parsed = parseAnkiTsv(text);

  // Door 1: the TSV import.
  const tsv = emptyDb();
  assert.deepEqual(countsOf(await importCards(parsed.entries, tsv)), { added: 2, review: 0, skipped: 0 });

  // Door 2: the deck API, which is what the dictionary button calls.
  const store = emptyDb();
  const deck = createDeck(store);
  assert.equal((await deck.addToReview({ hanzi: '好', pinyin: 'hǎo', english: ['good'], source: 'dict' })).created, true);
  assert.equal((await deck.addToReview({ hanzi: '好', pinyin: 'hào', english: ['to like'], source: 'dict' })).created, true);
  assert.equal(
    (await deck.addToReview({ hanzi: '好', pinyin: 'hǎo', english: ['good'], source: 'dict' })).created,
    false,
    'the same reading never enters twice',
  );

  // Both doors say the file is already there, twice.
  assert.deepEqual(await previewImport(parsed.entries, tsv), { new: 0, review: 0, existing: 2 });
  assert.deepEqual(await previewImport(parsed.entries, store), { new: 0, review: 0, existing: 2 });

  // An entry whose id is already taken is skipped, never overwritten.
  const clash = parseAnkiTsv('#separator:tab\n#columns:Hanzi\tPinyin\tMeaning\n好\thǎo\tOTHER').entries;
  assert.deepEqual(countsOf(await importCards(clash, tsv)), { added: 0, review: 0, skipped: 1 });
  const stored = (await loadCards(tsv)).filter((card) => card.hanzi === '好' && card.pinyin === 'hǎo');
  assert.deepEqual(stored.map((card) => card.english), [['good']]);
});

test('the TSV door knows the HSK spelling of a word already in the deck', async () => {
  // Card stored as the HSK list writes it; the TSV row (CEDICT style) splits
  // the syllables. One word: preview says "existing" and the import skips it.
  const db = emptyDb();
  await seed(db, [{ hanzi: '爸爸', pinyin: 'bàba', pinyinNumeric: 'ba4ba5', english: ['papá'], source: 'lesson' }]);
  const parsed = parseAnkiTsv('#separator:tab\n#columns:Hanzi\tPinyin\tMeaning\n爸爸\tbà ba\tfather');
  assert.deepEqual(await previewImport(parsed.entries, db), { new: 0, review: 0, existing: 1 });
  assert.deepEqual(countsOf(await importCards(parsed.entries, db)), { added: 0, review: 0, skipped: 1 });
  assert.equal((await loadCards(db)).length, 1);
});

test('parse: Anki file with directives, header row and HTML, numeric pinyin converted', () => {
  const text = [
    '#separator:Tab',
    '#html:true',
    '#notetype:Basic',
    '#deck:Chinese',
    'Hanzi\tPinyin\tMeaning\tTags',
    '<b>你</b>\tni3 hao3\tyou there; hi\thsk1 chinese',
    '\tno hanzi here\tx',
  ].join('\n');
  const { entries, errors } = parseAnkiTsv(text);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].hanzi, '你');
  assert.equal(entries[0].pinyin, 'nǐ hǎo');
  assert.deepEqual(entries[0].english, ['you there', 'hi']);
  assert.equal(entries[0].sourceDetail, 'hsk1');
  assert.equal(entries[0].source, 'anki');
  assert.equal(errors.length, 1);
});

test('parse: comma-separated file with header and default column order without header', () => {
  const csv = 'Hanzi,Pinyin,Meaning\n你,nǐ,you\n好,hǎo,good';
  assert.deepEqual(parseAnkiTsv(csv).entries.map((e) => e.hanzi), ['你', '好']);
  const noHeader = '你\tnǐ\tyou\t你好吗\tlesson\thsk:1 detail:hsk1-lesson-02';
  const [e] = parseAnkiTsv(noHeader).entries;
  assert.equal(e.example, '你好吗');
  assert.equal(e.sourceDetail, 'hsk1-lesson-02');
});

test('loadCards filters by source; sourcesOf lists distinct sources', async () => {
  const db = emptyDb();
  await seed(db, SEED);
  assert.deepEqual(sourcesOf(await loadCards(db)), ['dict', 'lesson']);
  assert.deepEqual((await loadCards(db, { source: 'lesson' })).map((c) => c.hanzi).sort(), ['你', '好']);
});

test('exportFilename uses the local date', () => {
  assert.match(exportFilename(new Date(2026, 10, 19).getTime()), /^chino-anki-2026-11-19\.tsv$/);
});

test('I12: importing 5000 cards is linear and stays under 1 s', async () => {
  const db = emptyDb();
  const lines = ['#separator:tab', `#columns:${ANKI_COLUMNS.join('\t')}`];
  for (let i = 0; i < 5000; i += 1) {
    const ch = String.fromCodePoint(0x4e00 + i);
    lines.push(`${ch}\tpy${i}\tmeaning ${i}`);
  }
  const { entries } = parseAnkiTsv(lines.join('\n'));
  assert.equal(entries.length, 5000);
  const started = performance.now();
  const result = await importCards(entries, db);
  const elapsed = performance.now() - started;
  assert.equal(result.added, 5000);
  assert.ok(elapsed < 1000, `import of 5000 cards took ${elapsed.toFixed(0)} ms (expected < 1000)`);
});

/* ---------------------------------------------------------------------------
 * Synthetic 10-note deck, shaped like an Anki export with planning columns.
 * Invented content: never real deck data.
 * ------------------------------------------------------------------------- */
const SYNTH_COLS = [
  'Hanzi', 'Pinyin', 'Meaning', 'Example', 'Source', 'Tags',
  'ExamplePinyin', 'ExampleMeaning', 'Interval', 'Ease', 'Reps', 'Lapses', 'DueEpochMs', 'Order',
];
const NOW = new Date(2026, 11, 29, 12, 0, 0).getTime();
const DAY = 86_400_000;

function syntheticDeck() {
  const rows = [
    // hanzi, pinyin, meaning, example, source, tags, exPinyin, exMeaning, ivl, ease, reps, lapses, dueMs, order
    ['甲', 'jiǎ', 'first', '甲方<b>乙</b>方。', 'synthetic-anki-deck', 'HSK1 noun', 'Jiǎ fāng yǐ fāng.', 'Party A and party B.', '', '', '', '', '', '1'],
    ['乙', 'yǐ', 'second', '乙<b>方</b>。', 'synthetic-anki-deck', 'HSK2 verb', 'Yǐ fāng.', 'Party B.', '', '', '', '', '', '2'],
    ['丙', 'bǐng', 'third', '', 'synthetic-anki-deck', 'HSK1 adj', '', '', '', '', '', '', '', '3'],
    ['丁', 'dīng', 'fourth', '丁&nbsp;字。', 'synthetic-anki-deck', 'HSK1', 'Dīng zì.', 'The character ding.', '8', '2.5', '4', '0', String(NOW + 2 * DAY), '4'],
    ['戊', 'wù', 'fifth', '戊<br>second line', 'synthetic-anki-deck', 'HSK1', 'Wù.', 'Fifth.', '10', '2.6', '3', '1', String(NOW + 5 * DAY), '5'],
    ['己', 'jǐ', 'sixth', '', 'synthetic-anki-deck', 'HSK2', '', '', '9', '2.4', '2', '0', String(NOW + 1 * DAY), '6'],
    ['庚', 'gēng', 'seventh', '', 'synthetic-anki-deck', 'HSK1', '', '', '', '', '', '', '', '7'],
    ['辛', 'xīn', 'eighth', '', 'synthetic-anki-deck', 'HSK1', '', '', '', '', '', '', '', '8'],
    ['壬', 'rén', 'ninth', '', 'synthetic-anki-deck', 'HSK1', '', '', '', '', '', '', '', '9'],
    ['癸', 'guǐ', 'tenth', '', 'synthetic-anki-deck', 'HSK1', '', '', '', '', '', '', '', '10'],
  ];
  return [
    '#separator:tab',
    `#columns:${SYNTH_COLS.join('\t')}`,
    ...rows.map((r) => r.join('\t')),
  ].join('\n');
}

test('synthetic deck: preview splits new / review / existing and keeps a duplicate out', async () => {
  const db = emptyDb();
  const deck = createDeck(db);
  await deck.addToReview({ hanzi: '甲', pinyin: 'jiǎ', english: ['first'], source: 'dict' });
  const { entries } = parseAnkiTsv(syntheticDeck());
  assert.equal(entries.length, 10);
  // 甲 already exists -> 6 new, 3 review, 1 existing.
  assert.deepEqual(await previewImport(entries, db), { new: 6, review: 3, existing: 1 });
  assert.deepEqual(countsOf(await importCards(entries, db, { now: NOW })), { added: 9, review: 3, skipped: 1 });
  assert.equal((await loadCards(db)).length, 10);
});

test('planning columns create a review card with its SM-2 state', async () => {
  const db = emptyDb();
  const { entries } = parseAnkiTsv(syntheticDeck());
  await importCards(entries, db, { now: NOW });
  const card = (await loadCards(db)).find((c) => c.hanzi === '丁');
  assert.equal(card.learning, false);
  assert.equal(card.interval, 8);
  assert.equal(card.ease, 2.5);
  assert.equal(card.reps, 4);
  assert.equal(card.reviews, 4);
  assert.equal(card.lapses, 0);
  assert.equal(card.due, NOW + 2 * DAY);
  assert.ok(card.firstReviewedAt < NOW, 'an imported review card is not new today');
  assert.equal(isNewCard(card), false);
});

test('imported review cards never use up today\'s cap of new cards', async () => {
  const db = emptyDb();
  await importCards(parseAnkiTsv(syntheticDeck()).entries, db, { now: NOW });
  const cards = await loadCards(db);
  assert.equal(countNewToday(cards, NOW), 0);
  const { queue, allowance } = buildQueue({ cards, now: NOW + 60_000, newLimit: 20, newToday: countNewToday(cards, NOW) });
  assert.equal(allowance, 20);
  assert.equal(queue.length, 7); // only the 7 new cards of the synthetic file
});

test('ease is clamped to the SM-2 minimum and lapses are kept', async () => {
  const db = emptyDb();
  const text = [
    '#separator:tab',
    '#columns:Hanzi\tPinyin\tMeaning\tInterval\tEase\tReps\tLapses\tDueEpochMs\tOrder',
    `戊\twù\tfifth\t10\t1.0\t3\t2\t${NOW}\t1`,
  ].join('\n');
  await importCards(parseAnkiTsv(text).entries, db, { now: NOW });
  const card = (await loadCards(db))[0];
  assert.equal(card.ease, 1.3);
  assert.equal(card.lapses, 2);
});

test('example columns land on the card with HTML entities decoded', async () => {
  const db = emptyDb();
  await importCards(parseAnkiTsv(syntheticDeck()).entries, db, { now: NOW });
  const jia = (await loadCards(db)).find((c) => c.hanzi === '甲');
  assert.equal(jia.example, '甲方乙方。');
  assert.equal(jia.examplePinyin, 'Jiǎ fāng yǐ fāng.');
  assert.equal(jia.exampleMeaning, 'Party A and party B.');
  const ding = (await loadCards(db)).find((c) => c.hanzi === '丁');
  assert.equal(ding.example, '丁 字。'); // &nbsp; decoded to a space
  const wu = (await loadCards(db)).find((c) => c.hanzi === '戊');
  assert.equal(wu.example, '戊 second line'); // <br> flattened
});

test('new cards keep the deck Order and the daily cap only lets 20 in', async () => {
  const db = emptyDb();
  const lines = ['#separator:tab', '#columns:Hanzi\tPinyin\tMeaning\tOrder'];
  for (let i = 0; i < 40; i += 1) {
    lines.push(`${String.fromCodePoint(0x4e00 + i)}\tpy${i}\tm${i}\t${40 - i}`);
  }
  await importCards(parseAnkiTsv(lines.join('\n')).entries, db, { now: NOW });
  const fresh = (await loadCards(db)).sort((a, b) => a.due - b.due);
  assert.equal(fresh.length, 40);
  assert.deepEqual(fresh.slice(0, 3).map((c) => c.order), [1, 2, 3]);
  const { queue, skippedNew } = buildQueue({ cards: fresh, now: NOW + 60_000, newLimit: 20, newToday: 0 });
  assert.equal(queue.length, 20);
  assert.equal(skippedNew, 20);
  assert.deepEqual(queue.map((c) => c.order), Array.from({ length: 20 }, (_, i) => i + 1));
});

test('reimporting never overwrites the progress of a word already in the deck', async () => {
  const db = emptyDb();
  const deck = createDeck(db);
  const { card } = await deck.addToReview({ hanzi: '戊', pinyin: 'wù', english: ['fifth'], source: 'lesson' });
  const { entries } = parseAnkiTsv(syntheticDeck());
  const before = await previewImport(entries, db);
  assert.equal(before.existing, 1);
  await importCards(entries, db, { now: NOW });
  const kept = (await loadCards(db)).find((c) => c.hanzi === '戊');
  assert.equal(kept.id, card.id);
  assert.equal(kept.source, 'lesson');
  assert.equal(kept.interval, 0);
  assert.equal(kept.reviews, 0);
});

test('undoImport removes exactly the batch it wrote, not every card of the Source', async () => {
  const db = emptyDb();
  const deck = createDeck(db);
  // An older card of the SAME source, already studied: undo must not touch it.
  const { card: old } = await deck.addToReview({ hanzi: '丙', pinyin: 'bǐng', english: ['third'], source: 'synthetic-anki-deck' });
  const reviewed = await deck.answer(old.id, 'good', NOW);

  const text = [
    '#separator:tab',
    '#columns:Hanzi\tPinyin\tMeaning\tSource',
    '甲\tjiǎ\tfirst\tsynthetic-anki-deck',
    '乙\tyǐ\tsecond\tsynthetic-anki-deck',
    '甲\tjiǎ\tfirst again\tsynthetic-anki-deck',
  ].join('\n');
  const { entries } = parseAnkiTsv(text);
  const first = await importCards(entries, db, { now: NOW });
  assert.deepEqual(countsOf(first), { added: 2, review: 0, skipped: 1 });
  assert.equal((await loadCards(db)).length, 3);

  assert.equal((await undoImport(first.ids, db)).removed, 2);
  const left = await loadCards(db);
  assert.equal(left.length, 1);
  assert.equal(left[0].id, old.id);
  assert.equal(left[0].reviews, reviewed.reviews);
  assert.equal(left[0].lastReviewed, reviewed.lastReviewed);
  assert.equal(left[0].interval, reviewed.interval);
  // Undo again is a no-op.
  assert.deepEqual(await undoImport(first.ids, db), { removed: 0, ids: first.ids });
});

test('legacy TSV without the new columns still imports as new cards', async () => {
  const db = emptyDb();
  const { entries } = parseAnkiTsv('你\tnǐ\tyou\t\tlesson\thsk:1');
  assert.equal(entries[0].planning, null);
  assert.equal(entries[0].order, null);
  assert.deepEqual(await previewImport(entries, db), { new: 1, review: 0, existing: 0 });
  await importCards(entries, db);
  const [card] = await loadCards(db);
  assert.equal(isNewCard(card), true);
  assert.equal(card.learning, true);
});
