/**
 * anki-collections.test.mjs — full collections flow: preview, selective
 * import, field mapping, re-import merge, revlog -> stats, undo, collections
 * list and round-trip export to .apkg.
 *
 * Every fixture is invented here: a synthetic SQLite collection (2 decks, 2
 * note types, new/learning/review/suspended cards, 3 revlog rows, 2 fake media
 * files) zipped into a real .apkg. No real deck is ever read or written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { readAnkiPackage, revlogTimeOf } from '../src/anki/package.js';
import { loadSqlite } from '../src/anki/sqlite.js';
import { createMediaStore } from '../src/anki/media-store.js';
import { createStorage, memoryDriver } from '../src/storage.js';
import { createDeck } from '../src/srs.js';
import {
  detectMapping, deckTree, packageWarnings, usesFsrs, previewPackage, importCollection,
  undoCollection, listCollections, mergeCard, createJournal,
} from '../src/anki/importer.js';
import { exportPackage, guidFor, hashId } from '../src/anki/exporter.js';
import { collectionIdFor } from '../src/anki/import-deck.js';
import { localDayKey } from '../src/day.js';
import { openZip } from '../src/anki/zip.js';

// ------------------------------------------------------------------ zip writer
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
function buildZip(files, { stored = [] } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = new TextEncoder().encode(name);
    const isStored = stored.includes(name);
    const body = isStored ? data : zlib.deflateRawSync(data);
    const crc = crc32(data);
    const header = [
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(isStored ? 0 : 8),
      ...u16(0), ...u16(0), ...u32(crc), ...u32(body.length), ...u32(data.length),
      ...u16(nameBytes.length), ...u16(0),
    ];
    locals.push(new Uint8Array(header), nameBytes, new Uint8Array(body));
    centrals.push(new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(isStored ? 0 : 8),
      ...u16(0), ...u16(0), ...u32(crc), ...u32(body.length), ...u32(data.length),
      ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(offset),
    ]), nameBytes);
    offset += header.length + nameBytes.length + body.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
    ...u32(centralSize), ...u32(offset), ...u16(0),
  ]);
  return Buffer.concat([...locals, ...centrals, end]);
}

// -------------------------------------------------------------- synthetic deck
const CRT = 1_759_968_000;
const DAY = 86_400;
const NOW = (CRT + 200 * DAY) * 1000;

const DECKS = [
  { id: 1, name: 'Sintético' },
  { id: 2, name: 'Sintético::Palabras' },
  { id: 3, name: 'Sintético::Frases' },
];

const MODELS = [
  {
    id: 100, name: 'Vocab', type: 0, css: '.card { font-size: 20px; }', flds: [
      { name: 'Key', ord: 0 }, { name: 'Simplified', ord: 1 }, { name: 'Pinyin', ord: 2 },
      { name: 'Meaning', ord: 3 }, { name: 'Audio', ord: 4 },
      { name: 'SentenceSimplified', ord: 5 }, { name: 'SentenceMeaning', ord: 6 },
      { name: 'Unused', ord: 7 },
    ],
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Simplified}}<br>{{Audio}}', afmt: '{{FrontSide}}<hr>{{Pinyin}} {{Meaning}} {{SentenceSimplified}} {{SentenceMeaning}}' }],
  },
  {
    id: 101, name: 'Nota JS', type: 0, css: '', flds: [{ name: 'Front', ord: 0 }, { name: 'Back', ord: 1 }],
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '<script>document.body.innerHTML="x"</script>{{Back}}' }],
  },
];

const NOTES_BASE = [
  {
    id: 1, guid: 'guid-1', mid: 100, mod: 1000, tags: ' verbo ',
    fields: ['k1', '你好', 'nǐ hǎo', 'hola', '[sound:hola.mp3]', '你好世界', 'hola mundo', 'x'],
  },
  {
    id: 2, guid: 'guid-2', mid: 100, mod: 1000, tags: '',
    fields: ['k2', '谢谢', 'xièxie', 'gracias; agradecer', '[sound:gracias.mp3]', '谢谢你', 'gracias a ti <img src="foto.jpg">', 'y'],
  },
  {
    id: 3, guid: 'guid-3', mid: 101, mod: 1000, tags: '',
    fields: ['frase', 'reverso'],
  },
];

const CARDS_BASE = [
  // Deck 2 (Palabras): one new, one review.
  { id: 11, nid: 1, did: 2, ord: 0, type: 0, queue: 0, due: 2, ivl: 0, factor: 0, reps: 0, lapses: 0, mod: 1000 },
  { id: 12, nid: 2, did: 2, ord: 0, type: 2, queue: 2, due: 5, ivl: 8, factor: 2500, reps: 4, lapses: 1, mod: 1000 },
  // Deck 3 (Frases): one suspended + one new.
  { id: 13, nid: 3, did: 3, ord: 0, type: 0, queue: -1, due: 0, ivl: 0, factor: 0, reps: 0, lapses: 0, mod: 1000 },
  { id: 14, nid: 1, did: 3, ord: 0, type: 0, queue: 0, due: 1, ivl: 0, factor: 0, reps: 0, lapses: 0, mod: 1000 },
];

const REVLOG = [
  { id: (CRT + 150 * DAY) * 1000 + 1, cid: 12, ease: 3, ivl: 8, lastIvl: 3, factor: 2500, time: 5000, type: 1 },
  { id: (CRT + 190 * DAY) * 1000 + 1, cid: 12, ease: 4, ivl: 8, lastIvl: 8, factor: 2500, time: 4000, type: 2 },
  { id: (CRT + 190 * DAY) * 1000 + 2, cid: 12, ease: 3, ivl: 8, lastIvl: 8, factor: 2500, time: 3000, type: 2 },
];

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

async function buildCollection({ notes = NOTES_BASE, cards = CARDS_BASE, revlog = REVLOG, extraTable = false } = {}) {
  const SQL = await loadSqlite();
  const db = new SQL.Database();
  db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,
    dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text)`);
  db.run(`CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
    tags text, flds text, sfld integer, csum integer, flags integer, data text)`);
  db.run(`CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer, mod integer,
    usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
    lapses integer, left integer, odue integer, odid integer, flags integer, data text)`);
  db.run(`CREATE TABLE revlog (id integer PRIMARY KEY, cid integer, usn integer, ease integer, ivl integer,
    lastIvl integer, factor integer, time integer, type integer)`);
  if (extraTable) db.run('CREATE TABLE addons_custom (id integer)');
  db.run('INSERT INTO col VALUES (1, ?, 0, 0, 11, 0, 0, 0, ?, ?, ?, ?, ?)', [
    CRT,
    JSON.stringify({ schedVer: 2 }),
    JSON.stringify(Object.fromEntries(MODELS.map((m) => [m.id, m]))),
    JSON.stringify(Object.fromEntries(DECKS.map((d) => [d.id, { id: d.id, name: d.name }]))),
    '{}', '{}',
  ]);
  for (const note of notes) {
    db.run('INSERT INTO notes VALUES (?, ?, ?, ?, 0, ?, ?, 0, 0, 0, \'\')', [
      note.id, note.guid, note.mid, note.mod, note.tags, note.fields.join('\u001f'),
    ]);
  }
  for (const card of cards) {
    db.run('INSERT INTO cards VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, \'\')', [
      card.id, card.nid, card.did, card.ord, card.mod, card.type, card.queue, card.due,
      card.ivl, card.factor, card.reps, card.lapses,
    ]);
  }
  for (const row of revlog) {
    db.run('INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)', [
      row.id, row.cid, row.ease, row.ivl, row.lastIvl, row.factor, row.time, row.type,
    ]);
  }
  const bytes = db.export();
  db.close();
  return new Uint8Array(bytes);
}

async function buildPackage(options = {}) {
  const collection = await buildCollection(options);
  return buildZip([
    { name: 'collection.anki2', data: collection },
    { name: 'media', data: new TextEncoder().encode(JSON.stringify({ 0: 'hola.mp3', 1: 'foto.jpg' })) },
    { name: '0', data: MP3 },
    { name: '1', data: JPG },
  ], { stored: ['0', '1'] });
}

async function freshWorld() {
  const store = createStorage(memoryDriver());
  const media = createMediaStore();
  return { store, media };
}

// ---------------------------------------------------------------- pure helpers
test('detectMapping picks Simplified, Pinyin, Meaning, sentence and audio fields', () => {
  const mapping = detectMapping(MODELS[0]);
  assert.equal(mapping.hanzi, 'Simplified');
  assert.equal(mapping.pinyin, 'Pinyin');
  assert.equal(mapping.meaning, 'Meaning');
  assert.equal(mapping.example, 'SentenceSimplified');
  assert.equal(mapping.audio, 'Audio');
});

test('deckTree nests subdecks and counts states', async () => {
  const result = await readAnkiPackage(await buildPackage());
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  const preview = await previewPackage(result, { ...(await freshWorld()), name: 'Sintético' });
  const tree = deckTree(result.decks, preview.cardsList);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].fullName, 'Sintético');
  assert.deepEqual(tree[0].children.map((node) => node.fullName), ['Sintético::Palabras', 'Sintético::Frases']);
  assert.equal(tree[0].cards, 4);
  assert.equal(preview.cardsList.length, 4);
});

test('warnings: JS template, unknown add-on table and unused field', async () => {
  const result = await readAnkiPackage(await buildPackage({ extraTable: true }));
  const warnings = packageWarnings(result);
  assert.deepEqual(warnings.jsTemplates, ['Nota JS']);
  assert.equal(warnings.addons, true);
  assert.ok(warnings.unusedFields.some((entry) => entry.field === 'Unused'));
  assert.equal(usesFsrs(result), false);
});

// ------------------------------------------------------------------- preview
test('preview: states, existing guids, media size and FSRS detection', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const preview = await previewPackage(result, { store, media, name: 'Sintético', now: NOW });
  assert.equal(preview.cards, 4);
  assert.equal(preview.states.new, 2);
  assert.equal(preview.states.review, 1);
  assert.equal(preview.states.suspended, 1);
  assert.equal(preview.existing, 0);
  assert.equal(preview.mediaCount, 2);
  assert.equal(preview.mediaBytes, MP3.length + JPG.length);
  assert.equal(preview.models[0].fields.length, 8);
  assert.equal(preview.models[0].mapping.hanzi, 'Simplified');
  assert.equal(preview.fsrs, false);

  // Import, then the preview counts the existing cards by guid.
  await importCollection(result, { name: 'Sintético', now: NOW, store, media });
  const again = await previewPackage(result, { store, media, name: 'Sintético', now: NOW + 1000 });
  assert.equal(again.existing, 4);
});

// ------------------------------------------------------------ selective import
test('import: deck filter imports only the chosen deck; revlog feeds stats', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const seen = [];
  const summary = await importCollection(result, {
    name: 'Sintético', now: NOW, store, media, deckIds: [2],
    onProgress: (info) => seen.push(info.phase),
  });
  assert.equal(summary.added, 2);
  assert.equal(summary.updated, 0);
  assert.equal(summary.skipped, 0);
  assert.ok(seen.includes('media'));
  assert.ok(seen.includes('cards'));
  const rows = (await store.list('srs')).map((row) => row.value);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((card) => card.anki.deckId).sort(), [2, 2]);
  // Media saved only for the selected deck's cards.
  assert.equal((await media.usage(summary.collectionId)).count, 2);
  assert.equal((await media.usage(summary.collectionId)).bytes, MP3.length + JPG.length);

  // Revlog rows of 150 and 190 days after crt become daily reviews.
  const statsRows = (await store.list('progress')).map((row) => row.value);
  const totalReviews = statsRows.reduce((sum, row) => sum + Number(row.reviews ?? 0), 0);
  assert.equal(totalReviews, 3);
  // Importing the same package again does not duplicate the history.
  await importCollection(result, { name: 'Sintético', now: NOW + 5000, store, media });
  const statsRows2 = (await store.list('progress')).map((row) => row.value);
  assert.equal(statsRows2.reduce((sum, row) => sum + Number(row.reviews ?? 0), 0), 3);
});

test('import: field mapping converts the note type to word cards of the app', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const mapping = {
    100: {
      convert: true,
      fields: { hanzi: 'Simplified', pinyin: 'Pinyin', meaning: 'Meaning', example: 'SentenceSimplified' },
    },
  };
  const summary = await importCollection(result, { name: 'Sintético', now: NOW, store, media, mapping });
  const rows = (await store.list('srs')).map((row) => row.value);
  const card = rows.find((entry) => entry.anki.noteGuid === 'guid-1');
  assert.equal(card.hanzi, '你好');
  assert.equal(card.pinyin, 'nǐ hǎo');
  assert.deepEqual(card.english, ['hola']);
  assert.equal(card.example, '你好世界');
  assert.equal(card.ankiFront, undefined);
  assert.equal(card.anki.converted, true);
  assert.equal(card.anki.collectionId, summary.collectionId);
  // Non converted note types keep their template.
  const other = rows.find((entry) => entry.anki.noteGuid === 'guid-3');
  assert.ok(other.ankiFront);
});

test('re-import: newer note updates content, newer app review keeps its progress', async () => {
  const result = await readAnkiPackage(await buildPackage({ cards: CARDS_BASE.filter((card) => card.did === 2), notes: NOTES_BASE.slice(0, 2) }));
  const { store, media } = await freshWorld();
  const first = await importCollection(result, { name: 'Sintético', now: NOW, store, media });
  const reviewCard = (await store.list('srs')).map((row) => row.value).find((card) => card.anki.noteGuid === 'guid-2');
  assert.equal(reviewCard.interval, 8);

  // The user studies the review card in the app after the import.
  const deck = createDeck(store);
  const studied = await deck.answer(reviewCard.id, 'good', NOW + DAY * 3 * 1000);
  assert.ok(studied.lastReviewed > NOW);

  // New package version: note 2 text changed (mod 2000), still old scheduling.
  const changedNotes = NOTES_BASE.slice(0, 2).map((note) => (
    note.guid === 'guid-2' ? { ...note, mod: 2000, fields: [...note.fields.slice(0, 3), 'gracias; agradecer (nuevo)', ...note.fields.slice(4)] } : note
  ));
  const newer = await readAnkiPackage(await buildPackage({ notes: changedNotes, cards: CARDS_BASE.filter((card) => card.did === 2).map((card) => ({ ...card, mod: 2000 })) }));
  const second = await importCollection(newer, { name: 'Sintético', now: NOW + DAY * 3 * 1000 + 2000, store, media, targetCollectionId: first.collectionId });
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);
  assert.equal(second.skipped, 1);

  const rows = (await store.list('srs')).map((row) => row.value);
  assert.equal(rows.length, 2);
  const merged = rows.find((card) => card.anki.noteGuid === 'guid-2');
  // New content ...
  assert.match(merged.ankiBack, /nuevo/);
  // ... but the app review (newer than the package) wins over the old schedule.
  assert.equal(merged.lastReviewed, studied.lastReviewed);
  assert.equal(merged.interval, studied.interval);
  assert.equal(merged.reps, studied.reps);
  // Same package twice is a no-op.
  const third = await importCollection(newer, { name: 'Sintético', now: NOW + DAY * 4 * 1000, store, media, targetCollectionId: first.collectionId });
  assert.equal(third.added, 0);
  assert.equal(third.updated, 0);
  assert.equal(third.skipped, 2);
});

test('mergeCard: package schedule wins when it is newer than the app review', () => {
  const existing = {
    id: 'c', anki: { noteMod: 100 }, lastReviewed: 1000, interval: 1, ease: 2.5, reps: 1, lapses: 0,
    due: 1000 + DAY, learning: false, suspended: false, lastRating: 'good', firstReviewedAt: 1000,
  };
  const incoming = {
    id: 'c', anki: { noteMod: 5000 }, lastReviewed: null, interval: 20, ease: 2.3, reps: 6, lapses: 1,
    due: 5000 + 20 * DAY, learning: false, suspended: false, lastRating: null, firstReviewedAt: null,
  };
  const older = mergeCard(existing, incoming, 4000);
  assert.equal(older.action, 'updated');
  assert.equal(older.card.interval, 20);
  const appNewer = mergeCard(existing, incoming, 500);
  assert.equal(appNewer.card.interval, 1);
  assert.equal(appNewer.card.lastReviewed, 1000);
});

test('cancel during import writes no card and reports cancelled', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  let calls = 0;
  const summary = await importCollection(result, {
    name: 'Sintético', now: NOW, store, media,
    isCancelled: () => (calls += 1) > 30,
  });
  assert.equal(summary.cancelled, false); // few cards: finishes before the 31st check
  const { store: store2, media: media2 } = await freshWorld();
  let flag = false;
  const cancelled = await importCollection(result, {
    name: 'Sintético', now: NOW, store: store2, media: media2,
    onProgress: ({ phase }) => { if (phase === 'media') flag = true; },
    isCancelled: () => flag,
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal((await store2.list('srs')).length, 0);
});

test('cancel mid-write rolls back cards, media and stats; a later import has no duplicates', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  // Cancel as soon as the deck receives its first card: the commit is running.
  let flag = false;
  let cardWrites = 0;
  store.onWrite(({ store: name }) => {
    if (name === 'srs') {
      cardWrites += 1;
      flag = true;
    }
  });
  const summary = await importCollection(result, { name: 'Sintético', now: NOW, store, media, isCancelled: () => flag });
  assert.equal(summary.cancelled, true);
  assert.equal(summary.rolledBack, true);
  assert.equal(summary.added, 0);
  assert.equal(summary.updated, 0);
  assert.ok(cardWrites >= 1, 'the import wrote at least one card before the cancel');
  assert.equal((await store.list('srs')).length, 0);
  assert.equal((await store.list('progress')).length, 0);
  assert.equal((await store.list('gamification')).length, 0);
  assert.equal((await media.usage(summary.collectionId)).count, 0);
  assert.equal((await media.listCollections()).length, 0);

  // Nothing half-imported: the full import afterwards is complete and unique.
  const full = await importCollection(result, { name: 'Sintético', now: NOW, store, media });
  assert.equal(full.cancelled, false);
  assert.ok(full.added >= 3);
  const rows = (await store.list('srs')).map((row) => row.value);
  // Two Anki cards of one note can map to the same app card; the deck holds them once.
  assert.ok(rows.length >= 3 && rows.length <= full.added);
});

test('cancel during the revlog stats rolls those stats back too', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const before = { days: {}, streak: 0, bestStreak: 0, lastDay: 0 };
  await store.set('gamification', 'state', before);
  let flag = false;
  store.onWrite(({ store: name }) => {
    if (name === 'progress') flag = true;
  });
  const summary = await importCollection(result, { name: 'Sintético', now: NOW, store, media, isCancelled: () => flag });
  assert.equal(summary.cancelled, true);
  assert.equal(summary.rolledBack, true);
  assert.equal((await store.list('srs')).length, 0);
  assert.equal((await store.list('progress')).length, 0);
  assert.deepEqual(await store.get('gamification', 'state'), before);
  assert.equal((await media.usage(summary.collectionId)).count, 0);
});

test('cancel while updating an existing collection leaves it exactly as it was', async () => {
  const first = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const imported = await importCollection(first, { name: 'Sintético', now: NOW, store, media });
  const cardsBefore = (await store.list('srs')).map((row) => row.value);
  const mediaBefore = await media.rows(imported.collectionId);
  const collectionsBefore = await media.listCollections();
  assert.ok(cardsBefore.length >= 3);
  assert.equal(mediaBefore.length, 2);

  // New package version: note 2 (and its card) changed -> the import updates cards.
  const changedNotes = NOTES_BASE.map((note) => (
    note.guid === 'guid-2' ? { ...note, mod: 3000, fields: [...note.fields.slice(0, 3), 'gracias (nuevo)', ...note.fields.slice(4)] } : note
  ));
  const changedCards = CARDS_BASE.map((card) => (card.id === 12 ? { ...card, mod: 3000 } : card));
  const newer = await readAnkiPackage(await buildPackage({ notes: changedNotes, cards: changedCards }));

  let flag = false;
  store.onWrite(({ store: name }) => {
    if (name === 'srs') flag = true;
  });
  const summary = await importCollection(newer, {
    name: 'Sintético', now: NOW + DAY * 1000, store, media,
    targetCollectionId: imported.collectionId, isCancelled: () => flag,
  });
  assert.equal(summary.cancelled, true);
  assert.equal(summary.rolledBack, true);
  assert.deepEqual((await store.list('srs')).map((row) => row.value), cardsBefore);
  assert.deepEqual(await media.rows(imported.collectionId), mediaBefore);
  assert.deepEqual(await media.listCollections(), collectionsBefore);
  const list = await listCollections({ store, media });
  assert.equal(list.length, 1);
  assert.equal(list[0].cards, cardsBefore.length);

  // And the same update without cancelling still lands.
  const done = await importCollection(newer, {
    name: 'Sintético', now: NOW + DAY * 1000, store, media, targetCollectionId: imported.collectionId,
  });
  assert.equal(done.cancelled, false);
  assert.equal(done.updated, 1);
  const merged = (await store.list('srs')).map((row) => row.value).find((card) => card.anki.noteGuid === 'guid-2');
  assert.match(merged.ankiBack, /nuevo/);
});

// ------------------------------------------------------- failing writes (quota)
const quotaError = () => {
  const error = new Error('quota exceeded');
  error.name = 'QuotaExceededError';
  return error;
};

/** The real in-memory store, but `set` throws when `shouldFail` says so. */
function failingStore(base, shouldFail) {
  const counts = { srs: 0, progress: 0, gamification: 0 };
  return {
    get: (name, key) => base.get(name, key),
    list: (name) => base.list(name),
    remove: (name, key) => base.remove(name, key),
    onWrite: (fn) => base.onWrite(fn),
    async set(name, key, value) {
      counts[name] = (counts[name] ?? 0) + 1;
      if (shouldFail(name, key, counts[name], value)) throw quotaError();
      return base.set(name, key, value);
    },
  };
}

/** The real in-memory store, but once the stats are written every delete fails,
 *  as if the tab had been closed while reverting: nothing can be undone. */
function dyingStore(base) {
  let armed = false;
  return {
    get: (name, key) => base.get(name, key),
    list: (name) => base.list(name),
    onWrite: (fn) => base.onWrite(fn),
    async set(name, key, value) {
      const out = await base.set(name, key, value);
      if (name === 'progress') armed = true;
      return out;
    },
    async remove(name, key) {
      if (armed) throw new Error('tab closed');
      return base.remove(name, key);
    },
  };
}

/** The real media store, but `save` fails on the nth file / nth collection put. */
function failingMedia(real, { saveAt = Infinity, putAt = Infinity } = {}) {
  let saved = 0;
  let puts = 0;
  return {
    backend: real.backend,
    rows: (...args) => real.rows(...args),
    putRow: (...args) => real.putRow(...args),
    remove: (...args) => real.remove(...args),
    usage: (...args) => real.usage(...args),
    deleteCollection: (...args) => real.deleteCollection(...args),
    listCollections: (...args) => real.listCollections(...args),
    getCollection: (...args) => real.getCollection(...args),
    removeCollection: (...args) => real.removeCollection(...args),
    async putCollection(record) {
      puts += 1;
      if (puts === putAt) throw quotaError();
      return real.putCollection(record);
    },
    async save(collectionId, items, options) {
      for (const item of items) {
        saved += 1;
        if (saved === saveAt) throw quotaError();
        await real.save(collectionId, [item], options);
      }
      return real.usage(collectionId);
    },
  };
}

async function expectUntouched({ store, media }, collectionId) {
  assert.equal((await store.list('srs')).length, 0, 'no cards left');
  assert.equal((await store.list('progress')).length, 0, 'no stats left');
  assert.equal((await store.list('gamification')).length, 0, 'no streak left');
  assert.equal((await media.usage(collectionId)).count, 0, 'no media left');
  assert.equal((await media.listCollections()).length, 0, 'no receipt left');
}

test('retrying after a failed import is not refused for bytes already counted', async () => {
  const bytes = await buildPackage();
  const archive = await openZip(bytes);
  const declared = archive.entries.reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);
  // Budget exactly the size of what the package holds: it fits, but only once.
  const result = await readAnkiPackage(bytes, { maxOutputBytes: declared });
  assert.equal(result.ok, true);
  const { store, media: real } = await freshWorld();
  const broken = failingMedia(real, { saveAt: 2 });
  await assert.rejects(importCollection(result, { name: 'Sintético', now: NOW, store, media: broken }), /quota/);
  // Same preview, same budget, same file: the retry must read the media again.
  const retry = await importCollection(result, { name: 'Sintético', now: NOW + 1000, store, media: real });
  assert.equal(retry.cancelled, false);
  assert.ok(retry.added >= 3);
  assert.equal((await real.usage(retry.collectionId)).count, 2);
});

test('media is stored one file at a time, as each one is read', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media: real } = await freshWorld();
  const sizes = [];
  const spy = {
    ...real,
    save: async (collectionId, items, options) => {
      sizes.push(items.length);
      return real.save(collectionId, items, options);
    },
  };
  const done = await importCollection(result, { name: 'Sintético', now: NOW, store, media: spy });
  assert.deepEqual(sizes, [1, 1], 'one save call per media file, never the whole package');
  assert.equal((await real.usage(done.collectionId)).count, 2);
});

test('a media read that fails mid-way leaves nothing behind', async () => {
  const base = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  let reads = 0;
  const readMedia = base.readMedia;
  const broken = {
    ...base,
    readMedia: async (name) => {
      reads += 1;
      if (reads === 2) throw new Error('media unreadable');
      return readMedia(name);
    },
  };
  await assert.rejects(importCollection(broken, { name: 'Sintético', now: NOW, store, media }), /unreadable/);
  assert.equal((await store.list('srs')).length, 0, 'no cards left');
  assert.equal((await store.list('progress')).length, 0, 'no stats left');
  assert.equal((await media.listCollections()).length, 0, 'no receipt left');
  assert.equal((await media.usage(collectionIdFor('Sintético', NOW))).count, 0, 'no media left');
});

test('a quota error on the second media file rolls the whole import back', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media: real } = await freshWorld();
  const media = failingMedia(real, { saveAt: 2 });
  await assert.rejects(importCollection(result, { name: 'Sintético', now: NOW, store, media }), /quota/);
  await expectUntouched({ store, media: real }, collectionIdFor('Sintético', NOW));
  // Retrying with a working store imports everything, once.
  const retry = await importCollection(result, { name: 'Sintético', now: NOW + 1000, store, media: real });
  assert.equal(retry.cancelled, false);
  assert.ok(retry.added >= 3);
  assert.equal(await real.usage(retry.collectionId).then((usage) => usage.count), 2);
  assert.equal((await store.list('progress')).reduce((sum, row) => sum + Number(row.value.reviews ?? 0), 0), 3);
});

test('a quota error while writing a card rolls back media, cards and stats', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store: base, media } = await freshWorld();
  const store = failingStore(base, (name, key, count) => name === 'srs' && count === 2);
  await assert.rejects(importCollection(result, { name: 'Sintético', now: NOW, store, media }), /quota/);
  assert.equal((await base.list('srs')).length, 0);
  assert.equal((await base.list('progress')).length, 0);
  assert.equal((await media.listCollections()).length, 0);
  assert.equal((await media.usage((await media.listCollections())[0]?.id ?? 'x')).count, 0);
  // The same import on the healthy store works and leaves one receipt.
  const done = await importCollection(result, { name: 'Sintético', now: NOW + 1000, store: base, media });
  assert.ok(done.added >= 3);
  assert.equal((await media.listCollections()).length, 1);
});

test('a quota error on the final collection record leaves no half import behind', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media: real } = await freshWorld();
  // putCollection #1 is the pending receipt, #2 the final one: fail there.
  const media = failingMedia(real, { putAt: 2 });
  await assert.rejects(importCollection(result, { name: 'Sintético', now: NOW, store, media }), /quota/);
  assert.equal((await store.list('srs')).length, 0);
  assert.equal((await store.list('progress')).length, 0);
  assert.equal((await real.listCollections()).length, 0);
  assert.equal((await real.rows('none')).length, 0);
  const retry = await importCollection(result, { name: 'Sintético', now: NOW + 1000, store, media: real });
  assert.equal(retry.cancelled, false);
  assert.equal((await real.listCollections()).length, 1);
  // Re-importing the same package twice must not double the revlog stats.
  const total = (await store.list('progress')).reduce((sum, row) => sum + Number(row.value.reviews ?? 0), 0);
  assert.equal(total, 3);
});

test('a tab that dies mid-import keeps what earlier imports already counted', async () => {
  const first = await readAnkiPackage(await buildPackage());
  const { store, media: real } = await freshWorld();
  await store.set('gamification', 'state', { days: {}, streak: 0, bestStreak: 0, lastDay: 0 });
  const imported = await importCollection(first, { name: 'Sintético', now: NOW, store, media: real });
  const totalReviews = async () => (await store.list('progress'))
    .reduce((sum, row) => sum + Number(row.value.reviews ?? 0), 0);
  assert.equal(await totalReviews(), 3);

  // New version of the same package: two more reviews, on a day never imported.
  const extra = [
    { id: (CRT + 195 * DAY) * 1000 + 1, cid: 12, ease: 3, ivl: 8, lastIvl: 8, factor: 2500, time: 3000, type: 2 },
    { id: (CRT + 195 * DAY) * 1000 + 2, cid: 12, ease: 3, ivl: 8, lastIvl: 8, factor: 2500, time: 3000, type: 2 },
  ];
  const second = await readAnkiPackage(await buildPackage({ revlog: [...REVLOG, ...extra] }));

  // The final receipt fails (3rd put: pending, stats-annotated pending, final)
  // and then the tab dies while reverting (deletes stop working): what is left
  // on disk is exactly what a killed tab leaves.
  const media = failingMedia(real, { putAt: 3 });
  await assert.rejects(importCollection(second, {
    name: 'Sintético', now: NOW + DAY * 1000, store: dyingStore(store), media,
    targetCollectionId: imported.collectionId,
  }), /tab closed|quota/);

  // The receipt left on disk remembers everything the earlier import counted.
  const receipt = (await real.listCollections()).find((entry) => entry.id === imported.collectionId);
  assert.equal(receipt.pending, true);
  assert.equal(receipt.revlogSeen.length, 5, 'old and new revlog rows stay marked as seen');
  const extraDay = localDayKey(new Date(revlogTimeOf(extra[0].id)));
  assert.equal(receipt.statsAdded.days[extraDay], 2);

  // Re-import: the new reviews are not counted twice.
  await importCollection(second, {
    name: 'Sintético', now: NOW + 2 * DAY * 1000, store, media: real, targetCollectionId: imported.collectionId,
  });
  assert.equal(await totalReviews(), 5);

  // Undo leaves the statistics exactly at zero.
  await undoCollection(imported.collectionId, { store, media: real });
  assert.equal(await totalReviews(), 0);
  assert.deepEqual((await store.get('gamification', 'state')).days, {});
});

test('rollback subtracts the imported counters and keeps another tab review', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media: real } = await freshWorld();
  const dayOne = localDayKey(new Date(revlogTimeOf(REVLOG[0].id)));
  await store.set('progress', `stats:${dayOne}`, { reviews: 4, lessons: 0, readings: 0, strokes: 0, minutes: 0 });
  await store.set('gamification', 'state', { days: {}, streak: 0, bestStreak: 0, lastDay: 0 });
  // Another tab studies while the import is committing: its day and its review
  // land on top of the counters this import already wrote.
  let foreign = false;
  store.onWrite(async ({ store: name }) => {
    if (name !== 'gamification' || foreign) return;
    foreign = true;
    const state = await store.get('gamification', 'state');
    await store.set('gamification', 'state', { ...state, days: { ...state.days, 99999: 3 }, streak: 3 });
    await store.set('progress', `stats:${dayOne}`, { reviews: 9, lessons: 0, readings: 0, strokes: 0, minutes: 0 });
  });
  // The final receipt fails after the stats are on disk: everything reverts.
  const media = failingMedia(real, { putAt: 3 });
  await assert.rejects(importCollection(result, { name: 'Sintético', now: NOW, store, media }), /quota/);
  assert.equal((await store.list('srs')).length, 0, 'no cards left');
  const state = await store.get('gamification', 'state');
  assert.deepEqual(Object.keys(state.days), ['99999'], 'imported days gone, foreign day kept');
  assert.equal(state.streak, 3, 'the foreign streak stays');
  const stats = await store.get('progress', `stats:${dayOne}`);
  assert.equal(stats.reviews, 8, 'our 1 review went, the foreign 4 stay');
  assert.equal((await store.list('progress')).length, 1, 'the days only we wrote are gone');
});

test('undo lowers the streak the import had created but keeps no extra day', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  await store.set('gamification', 'state', { days: {}, streak: 0, bestStreak: 0, lastDay: 0 });
  const imported = await importCollection(result, { name: 'Sintético', now: NOW, store, media });
  await undoCollection(imported.collectionId, { store, media });
  assert.deepEqual(await store.get('gamification', 'state'), { days: {}, streak: 0, bestStreak: 0, lastDay: 0 });
});

test('rollback keeps a review another tab wrote after our import write', async () => {
  const store = createStorage(memoryDriver());
  await store.set('srs', 'card-1', { id: 'card-1', reviews: 1, lastReviewed: 10 });
  const journal = createJournal(store);
  await journal.set('srs', 'card-1', { id: 'card-1', reviews: 1, lastReviewed: 10, imported: true });
  // Another tab answers the card while the import is still committing.
  await store.set('srs', 'card-1', { id: 'card-1', reviews: 2, lastReviewed: 99, imported: true });
  const result = await journal.rollback();
  assert.equal(result.kept, 1, 'the newer review is not overwritten');
  const current = await store.get('srs', 'card-1');
  assert.equal(current.reviews, 2);
  assert.equal(current.lastReviewed, 99);
});

// ------------------------------------------------------------------ undo/list
test('collections list and undo remove only that collection; own cards stay', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  // Own app card unrelated to Anki.
  await store.set('srs', 'own-1', {
    id: 'own-1', hanzi: '我', simp: '我', pinyin: 'wǒ', english: ['yo'], source: 'dict', reps: 2,
    interval: 5, ease: 2.5, due: NOW, learning: false, lastReviewed: NOW, firstReviewedAt: NOW, reviews: 2, lapses: 0,
  });
  const a = await importCollection(result, { name: 'Colección A', now: NOW, store, media, deckIds: [2] });
  const b = await importCollection(result, { name: 'Colección B', now: NOW + 1000, store, media, deckIds: [3] });
  let list = await listCollections({ store, media });
  assert.equal(list.length, 2);
  const entryA = list.find((entry) => entry.id === a.collectionId);
  assert.equal(entryA.cards, 2);
  assert.ok(entryA.mediaBytes > 0);
  assert.equal(entryA.importedAt, NOW);

  const undone = await undoCollection(a.collectionId, { store, media });
  assert.equal(undone.removed, 2);
  assert.equal(undone.media.files, 2);
  const rows = (await store.list('srs')).map((row) => row.value);
  assert.equal(rows.some((card) => card.id === 'own-1'), true);
  assert.equal(rows.some((card) => card.anki?.collectionId === a.collectionId), false);
  assert.equal(rows.some((card) => card.anki?.collectionId === b.collectionId), true);
  list = await listCollections({ store, media });
  assert.deepEqual(list.map((entry) => entry.id), [b.collectionId]);
  // Stats added by A are reverted.
  const totalReviews = (await store.list('progress')).map((row) => row.value).reduce((sum, row) => sum + Number(row.reviews ?? 0), 0);
  assert.equal(totalReviews, 0);
});

// ------------------------------------------------------------ export/roundtrip
test('export: .apkg keeps guid/mid, planning and media; roundtrip matches state', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { store, media } = await freshWorld();
  const summary = await importCollection(result, { name: 'Sintético', now: NOW, store, media, deckIds: [2] });
  const rows = (await store.list('srs')).map((row) => row.value);
  const deck = createDeck(store);

  // Study 3 cards: the new one and the review one, twice/once.
  const newCard = rows.find((card) => card.anki.noteGuid === 'guid-1');
  const reviewCard = rows.find((card) => card.anki.noteGuid === 'guid-2');
  const learned = [];
  learned.push(await deck.answer(newCard.id, 'good', NOW + DAY * 1000));
  learned.push(await deck.answer(reviewCard.id, 'good', NOW + DAY * 1000 + 1000));
  learned.push(await deck.answer(reviewCard.id, 'easy', NOW + DAY * 2 * 1000));
  const before = new Map((await store.list('srs')).map((row) => [row.value.id, row.value]));

  const exported = await exportPackage({ store, media, now: NOW + DAY * 3 * 1000 });
  assert.ok(exported.bytes.length > 100);
  assert.match(exported.filename, /^chino-anki-\d{4}-\d{2}-\d{2}\.apkg$/);
  assert.equal(exported.stats.cards, 2);
  assert.equal(exported.stats.media, 2);
  assert.ok(exported.stats.revlog >= 3);

  // Read the exported package with our own reader: legacy, notes preserved.
  const reread = await readAnkiPackage(exported.bytes);
  assert.equal(reread.ok, true, reread.ok ? '' : JSON.stringify(reread.error));
  assert.equal(reread.format, 'anki2');
  assert.equal(reread.notes.length, 2);
  assert.equal(reread.cards.length, 2);
  assert.ok(reread.notes.some((note) => note.guid === 'guid-1' && note.mid === 100));
  assert.ok(reread.notes.some((note) => note.guid === 'guid-2' && note.mid === 100));
  assert.ok(reread.models.some((model) => model.id === 100 && model.fields.length === 8));
  assert.equal(Object.keys(reread.media).length, 2);

  // Import into a clean base: the scheduling state matches.
  const clean = await freshWorld();
  const imported = await importCollection(reread, { name: 'Reimportada', now: NOW + DAY * 3 * 1000, store: clean.store, media: clean.media });
  assert.equal(imported.added, 2);
  const after = (await clean.store.list('srs')).map((row) => row.value);
  for (const original of before.values()) {
    const copy = after.find((card) => card.anki.noteGuid === original.anki.noteGuid);
    assert.ok(copy, `missing ${original.anki.noteGuid}`);
    assert.equal(copy.interval, original.interval);
    assert.equal(copy.ease, original.ease);
    assert.equal(copy.reps, original.reps);
    assert.equal(copy.lapses, original.lapses);
    assert.equal(copy.learning, original.learning);
    assert.equal(copy.suspended, original.suspended);
    // Anki stores due in whole days from crt: allow half a day of rounding.
    assert.ok(Math.abs(copy.due - original.due) <= DAY * 1000, `due ${copy.due} vs ${original.due}`);
  }
});

test('export: own app cards become a synthetic note type with stable guid', async () => {
  const { store, media } = await freshWorld();
  const own = {
    id: 'd123', hanzi: '好', simp: '好', pinyin: 'hǎo', english: ['bueno'], source: 'dict', example: '你好',
    reps: 3, interval: 10, ease: 2.4, due: NOW + 10 * DAY, learning: false, suspended: false,
    lastReviewed: NOW, lastRating: 'good', firstReviewedAt: NOW, reviews: 3, lapses: 1, reviews: 3,
  };
  await store.set('srs', own.id, own);
  const exported = await exportPackage({ store, media, now: NOW });
  const reread = await readAnkiPackage(exported.bytes);
  assert.equal(reread.ok, true);
  assert.equal(reread.notes.length, 1);
  assert.equal(reread.notes[0].guid, guidFor('d123'));
  assert.equal(reread.notes[0].mid, 9900000001);
  assert.equal(reread.cards[0].ivl, 10);
  assert.equal(reread.cards[0].factor, 2400);
  assert.equal(reread.cards[0].lapses, 1);
  assert.ok(reread.revlog.length >= 1);
  assert.equal(typeof hashId('x'), 'number');
});
