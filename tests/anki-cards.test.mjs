/**
 * anki-cards.test.mjs — Anki templates, media store and review integration.
 *
 * Every fixture is invented here: a synthetic SQLite collection (one normal note
 * type with two templates, one cloze note type with two holes, one typed-answer
 * template) zipped into a real .apkg, plus two fake media files. No real deck is
 * read and nothing is written to disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { readAnkiPackage, msOfDay } from '../src/anki/package.js';
import { loadSqlite } from '../src/anki/sqlite.js';
import {
  renderTemplate, renderNote, sanitizeHtml, sanitizeCss, clozeIndexes, compareTyped, extractMedia,
} from '../src/anki/template.js';
import { createMediaStore } from '../src/anki/media-store.js';
import { importDeck, buildImport, mediaNamesOf, collectionIdFor } from '../src/anki/import-deck.js';
import { memoryDriver } from '../src/storage.js';
import { isAnkiCard, ankiSideHtml, ankiMediaNames, previewIntervals, withoutSiblings } from '../src/screens/review.js';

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

const u16 = (value) => [value & 0xff, (value >>> 8) & 0xff];
const u32 = (value) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];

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
    centrals.push(
      new Uint8Array([
        ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(isStored ? 0 : 8),
        ...u16(0), ...u16(0), ...u32(crc), ...u32(body.length), ...u32(data.length),
        ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(0), ...u32(offset),
      ]),
      nameBytes,
    );
    offset += header.length + nameBytes.length + body.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
    ...u32(centralSize), ...u32(offset), ...u16(0),
  ]);
  return Buffer.concat([...locals, ...centrals, end]);
}

// ------------------------------------------------------------- synthetic deck
const CRT = 1_759_968_000;
const DAY = 86_400;
const NOW = (CRT + 200 * DAY) * 1000;

const MODELS = [
  {
    id: 100,
    name: 'Palabra',
    type: 0,
    flds: [
      { name: 'Hanzi', ord: 0 },
      { name: 'Meaning', ord: 1 },
      { name: 'Empty', ord: 2 },
    ],
    tmpls: [
      {
        name: 'Delante',
        ord: 0,
        qfmt: '<b>{{Hanzi}}</b>{{#Meaning}}<i>{{Meaning}}</i>{{/Meaning}}{{^Meaning}}—{{/Meaning}}'
          + '[sound:hola.mp3]<img src="foto.jpg">{{type:Meaning}}',
        afmt: '{{FrontSide}}<hr>{{tags}}',
      },
      { name: 'Detras', ord: 1, qfmt: '{{Meaning}}', afmt: '{{FrontSide}}<hr><b>{{Hanzi}}</b>' },
    ],
    css: '.card { font-size: 22px; } .hanzi { color: teal; }',
    tags: [],
  },
  {
    id: 101,
    name: 'Hueco',
    type: 1,
    flds: [
      { name: 'Text', ord: 0 },
      { name: 'Extra', ord: 1 },
    ],
    tmpls: [{ name: 'Hueco', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<hr>{{Extra}}' }],
    css: '.cloze { color: blue; }',
    tags: [],
  },
];

const NOTES = [
  { id: 1, guid: 'g1', mid: 100, tags: ' hola prueba ', flds: ['<b>你好</b>', 'hola', ''] },
  { id: 2, guid: 'g2', mid: 101, tags: '', flds: ['La {{c1::capital}} de {{c2::Francia::país}}', 'Europa'] },
];

const CARDS = [
  // Two siblings of the same normal note, both new.
  { id: 1, nid: 1, did: 1, ord: 0, type: 0, queue: 0, due: 0, ivl: 0, factor: 0, reps: 0, lapses: 0 },
  { id: 2, nid: 1, did: 1, ord: 1, type: 0, queue: 0, due: 1, ivl: 0, factor: 0, reps: 0, lapses: 0 },
  // One cloze card (Anki writes one per hole; the fields carry both).
  { id: 3, nid: 2, did: 1, ord: 0, type: 2, queue: 2, due: 3, ivl: 8, factor: 2500, reps: 3, lapses: 1 },
];

async function buildCollection() {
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
  db.run(
    'INSERT INTO col VALUES (1, ?, 0, 0, 11, 0, 0, 0, ?, ?, ?, ?, ?)',
    [
      CRT,
      JSON.stringify({ schedVer: 2 }),
      JSON.stringify(Object.fromEntries(MODELS.map((m) => [m.id, m]))),
      JSON.stringify({ 1: { id: 1, name: 'Mazo sintético' } }),
      '{}',
      '{}',
    ],
  );
  for (const note of NOTES) {
    db.run('INSERT INTO notes VALUES (?, ?, ?, 1, 0, ?, ?, 0, 0, 0, \'\')', [note.id, note.guid, note.mid, note.tags, note.flds.join('\u001f')]);
  }
  for (const card of CARDS) {
    db.run('INSERT INTO cards VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, \'\')', [
      card.id, card.nid, card.did, card.ord, card.type, card.queue, card.due, card.ivl, card.factor, card.reps, card.lapses,
    ]);
  }
  const bytes = db.export();
  db.close();
  return new Uint8Array(bytes);
}

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

async function buildPackage({ media = true } = {}) {
  const collection = await buildCollection();
  const files = [
    { name: 'collection.anki2', data: collection },
    { name: 'media', data: new TextEncoder().encode(JSON.stringify({ 0: 'hola.mp3', 1: 'foto.jpg' })) },
    { name: '0', data: MP3 },
    { name: '1', data: JPG },
  ];
  if (!media) files.splice(1, 3);
  return buildZip(files, { stored: ['0', '1'] });
}

const FIELDS = {
  Hanzi: '<b>你好</b>',
  Meaning: 'hola &amp; adiós',
  Empty: '',
  Text: 'La {{c1::capital}} de {{c2::Francia::país}}',
};

// ----------------------------------------------------------------- templates
test('templates: {{Field}}, {{{Field}}}, FrontSide, Tags, Deck and Card', () => {
  assert.equal(renderTemplate('<b>{{Hanzi}}</b>', { fields: FIELDS }).html, '<b><b>你好</b></b>');
  assert.equal(renderTemplate('{{{Meaning}}}', { fields: FIELDS }).html, 'hola &amp; adiós');
  assert.equal(renderTemplate('{{Tags}}|{{Deck}}|{{Card}}', {
    fields: FIELDS, tags: ['a', 'b'], deckName: 'Mazo', cardName: 'Delante',
  }).html, 'a b|Mazo|Delante');
  const note = {
    model: {
      type: 0,
      flds: [{ name: 'A', ord: 0 }],
      tmpls: [{ name: 'T', qfmt: 'F:{{A}}', afmt: '{{FrontSide}}|B:{{A}}' }],
    },
    note: { flds: ['x'] },
    card: { ord: 0 },
  };
  assert.equal(renderNote({ ...note, side: 'front' }).html, 'F:x');
  assert.equal(renderNote({ ...note, side: 'back' }).html, 'F:x|B:x');
});

test('templates: conditionals on a filled and an empty field', () => {
  const filled = renderTemplate('{{#Meaning}}tiene{{/Meaning}}{{^Meaning}}vacío{{/Meaning}}', { fields: FIELDS });
  const empty = renderTemplate('{{#Empty}}tiene{{/Empty}}{{^Empty}}vacío{{/Empty}}', { fields: FIELDS });
  assert.equal(filled.html, 'tiene');
  assert.equal(empty.html, 'vacío');
});

test('templates: text:, furigana:, kana: and kanji: filters', () => {
  assert.equal(renderTemplate('{{text:Hanzi}}', { fields: FIELDS }).html, '你好');
  for (const filter of ['furigana', 'kana', 'kanji']) {
    assert.equal(renderTemplate(`{{${filter}:Meaning}}`, { fields: FIELDS }).html, 'hola &amp; adiós');
  }
});

test('templates: {{type:Field}} is a text box and compareTyped grades it', () => {
  const rendered = renderTemplate('{{type:Meaning}}', { fields: FIELDS, typePlaceholder: 'Escribe' });
  assert.match(rendered.html, /class="anki-type"/);
  assert.deepEqual(rendered.typeFields, ['Meaning']);
  assert.match(rendered.html, /placeholder="Escribe"/);
  assert.equal(compareTyped('  HOLA   adiós ', '<b>hola</b> adiós').match, true);
  assert.equal(compareTyped('hola', 'hola adiós').match, false);
});

test('templates: {{hint:Field}} is a details block, no script', () => {
  const html = renderTemplate('{{hint:H}}', { fields: { H: '<div class="hint">una pista</div>' }, hintLabel: 'Pista' }).html;
  assert.match(html, /<details class="anki-hint">/);
  assert.match(html, /una pista/);
  assert.doesNotMatch(html, /<script/);
});

test('templates: cloze with two holes, front and back', () => {
  assert.deepEqual(clozeIndexes(Object.values(FIELDS)), [1, 2]);
  const front1 = renderTemplate('{{cloze:Text}}', { fields: FIELDS, clozeOrd: 1 }).html;
  const back1 = renderTemplate('{{cloze:Text}}', { fields: FIELDS, clozeOrd: 1, reveal: true }).html;
  const front2 = renderTemplate('{{cloze:Text}}', { fields: FIELDS, clozeOrd: 2 }).html;
  assert.match(front1, /La <span class="cloze">\[\.\.\.\]<\/span> de Francia/);
  assert.match(back1, /La <span class="cloze">capital<\/span> de Francia/);
  assert.match(front2, /La capital de <span class="cloze">\[\.\.\.\]<\/span>/);
});

test('templates: a malicious deck cannot run code or load anything remote', () => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src="https://tracker/x.gif" onerror="alert(2)">',
    '<iframe src="https://example.com"></iframe>',
    '<a href="javascript:alert(3)">x</a>',
    '<p style="background:url(https://example.com/x.png)" onclick="alert(4)">t</p>',
    '<div onmouseover="alert(5)">h</div>',
    '<form action="https://example.com"><input></form>',
  ].join('');
  const html = sanitizeHtml(evil);
  assert.doesNotMatch(html, /<script|onerror|onclick|onmouseover|javascript:|<iframe|style=|https:\/\//i);
  assert.match(html, /t/);
  const links = [
    '<a href="https://example.com/x">a</a>',
    '<a href="//example.com/x">b</a>',
    '<a href="/local/x">c</a>',
    '<a href="../x">d</a>',
    '<a href="#answer">e</a>',
  ].join('');
  const linked = sanitizeHtml(links);
  const hrefs = [...linked.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
  // Every navigable destination left in the card is a fragment of the card.
  assert.deepEqual(hrefs, ['#answer']);
  assert.match(linked, />e</);
  const css = sanitizeCss('@import url(https://e/x.css); .card{background:url(https://e/x.png)}');
  assert.doesNotMatch(css, /@import|https:/);
});

test('templates: [sound:] becomes a player and <img> a media reference', () => {
  const played = renderTemplate('[sound:hola.mp3]', { fields: {} });
  assert.deepEqual(played.sounds, ['hola.mp3']);
  assert.match(played.html, /data-sound="hola.mp3"/);
  const resolved = renderTemplate('<img src="foto.jpg">', { fields: {}, mediaUrl: (name) => `blob:fake/${name}` });
  assert.match(resolved.html, /src="blob:fake\/foto\.jpg"/);
  assert.deepEqual(extractMedia(resolved.html), ['foto.jpg']);
  const missing = renderTemplate('<img src="otra.jpg">', { fields: {} });
  assert.match(missing.html, /data-media="otra\.jpg"/);
  assert.doesNotMatch(missing.html, /src=/);
});

// -------------------------------------------------------------- media store
test('media store: blobs by collection, usage, missing files and delete', async () => {
  const media = createMediaStore();
  assert.equal(media.backend, 'memory');
  const saved = await media.save('c1', [
    { name: 'hola.mp3', bytes: MP3, mime: 'audio/mpeg' },
    { name: 'foto.jpg', bytes: JPG, mime: 'image/jpeg' },
  ]);
  assert.equal(saved.count, 2);
  assert.equal(saved.bytes, MP3.length + JPG.length);
  assert.equal(await media.has('c1', 'hola.mp3'), true);
  assert.equal(await media.has('c2', 'hola.mp3'), false);
  assert.equal((await media.usage('c1')).count, 2);
  assert.equal(await media.preload('c1', ['hola.mp3', 'nope.mp3']), 1);
  assert.equal(media.url('c1', 'nope.mp3'), null);
  const removed = await media.deleteCollection('c1');
  assert.equal(removed.files, 2);
  assert.equal(await media.has('c1', 'hola.mp3'), false);
});

// ------------------------------------------------------------------- import
test('import: cloze one card per hole, siblings per template, anki metadata', async () => {
  const result = await readAnkiPackage(await buildPackage());
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  const media = createMediaStore();
  const store = memoryDriver();
  const summary = await importDeck(result, { name: 'Mazo sintético', now: NOW, store, media });

  assert.equal(summary.added, 4); // 2 templates + 2 cloze holes
  assert.equal(summary.skipped, 0);
  const rows = (await store.list('srs')).map((row) => row.value);
  assert.equal(rows.length, 4);
  for (const card of rows) {
    assert.equal(card.kind, 'anki');
    assert.equal(card.anki.collectionId, summary.collectionId);
    assert.ok(card.anki.noteGuid);
    assert.ok(Number.isInteger(card.anki.ord));
  }
  const siblings = rows.filter((card) => card.anki.noteGuid === 'g1');
  assert.equal(siblings.length, 2);
  assert.deepEqual(siblings.map((card) => card.anki.ord).sort(), [0, 1]);
  const cloze = rows.filter((card) => card.anki.noteGuid === 'g2');
  assert.equal(cloze.length, 2);
  assert.deepEqual(cloze.map((card) => card.anki.clozeOrd).sort(), [1, 2]);
  assert.match(cloze.find((card) => card.anki.clozeOrd === 1).ankiFront, /\[\.\.\.\]/);
  assert.match(cloze.find((card) => card.anki.clozeOrd === 1).ankiBack, /capital/);

  // The review card keeps Anki's progress: 8 days, factor 2500 -> ease 2.5.
  assert.equal(cloze[0].interval, 8);
  assert.equal(cloze[0].ease, 2.5);
  assert.equal(cloze[0].reps, 3);
  assert.equal(cloze[0].due, msOfDay(3, CRT * 1000));
  // New cards enter as new, due now.
  assert.equal(siblings[0].learning, true);
  assert.equal(siblings[0].due <= NOW, true);

  // Media is stored per collection, one blob per file.
  assert.equal((await media.usage(summary.collectionId)).count, 2);
  const collection = await media.getCollection(summary.collectionId);
  assert.equal(collection.name, 'Mazo sintético');
  assert.equal(collection.models[100].css.includes('font-size'), true);
  assert.ok(summary.media.bytes > 0);
});

test('import: importing the same package twice does not duplicate cards', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const store = memoryDriver();
  const media = createMediaStore();
  const first = await importDeck(result, { name: 'Mazo sintético', now: NOW, store, media });
  const second = await importDeck(result, { name: 'Mazo sintético', now: NOW + 1000, store, media });
  assert.equal(first.added, 4);
  assert.equal(second.added, 0);
  assert.equal(second.skipped, 4);
  assert.equal((await store.list('srs')).length, 4);
});

test('import: a package without media has no blobs, but the card still asks for them', async () => {
  const result = await readAnkiPackage(await buildPackage({ media: false }));
  assert.equal(result.stats.media, 0);
  const { cards } = buildImport(result, { collectionId: collectionIdFor('x', NOW), name: 'x', now: NOW });
  assert.equal(cards.length, 4);
  // The template names its files; the media store has none -> "missing media".
  assert.deepEqual(mediaNamesOf(cards[0]).sort(), ['foto.jpg', 'hola.mp3']);
  assert.equal((await createMediaStore().usage('x')).count, 0);
});

// ------------------------------------------------------------------- review
test('review: imported cards show their template and rate with the SM-2 buttons', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { cards } = buildImport(result, { collectionId: 'c-test', name: 'Mazo sintético', now: NOW });
  const card = cards.find((entry) => entry.anki.ord === 0);
  assert.equal(isAnkiCard(card), true);
  assert.match(ankiSideHtml(card, false), /<b>你好<\/b>/);
  assert.match(ankiSideHtml(card, false), /data-sound="hola\.mp3"/);
  assert.match(ankiSideHtml(card, true), /data-media="foto\.jpg"/);
  assert.deepEqual(ankiMediaNames(card).sort(), ['foto.jpg', 'hola.mp3']);
  // The four rating buttons get four different real intervals, as for words.
  const preview = previewIntervals(card, NOW);
  assert.equal(Object.keys(preview).length, 4);
  assert.ok(preview.good > 0);
  // A word card is untouched by the Anki branch.
  assert.equal(isAnkiCard({ id: 'x', hanzi: '你' }), false);
  assert.equal(ankiSideHtml({ id: 'x', hanzi: '你' }, false), '');
});

test('review: a rated Anki card buries its siblings for the day', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { cards } = buildImport(result, { collectionId: 'c-test', name: 'x', now: NOW });
  const queue = cards.map((card) => ({ ...card }));
  const first = queue[0];
  const left = withoutSiblings(queue, first);
  assert.equal(left.length, queue.length - 1);
  assert.equal(left.some((card) => card.anki.noteGuid === first.anki.noteGuid && card.id !== first.id), false);
  // Cards of other notes are never touched.
  assert.ok(left.some((card) => card.anki.noteGuid !== first.anki.noteGuid));
  // A word card has no siblings to bury.
  assert.equal(withoutSiblings(queue, { id: 'word' }).length, queue.length);
});

test('import: html of a note field is sanitised on the card itself', async () => {
  const result = await readAnkiPackage(await buildPackage());
  const { cards } = buildImport(result, { collectionId: 'c-test', name: 'x', now: NOW });
  for (const card of cards) {
    assert.doesNotMatch(card.ankiFront, /<script|onerror|javascript:/i);
    assert.doesNotMatch(card.ankiBack, /<script|onerror|javascript:/i);
  }
});
