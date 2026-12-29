/**
 * anki-package.test.mjs — the Anki package reader (src/anki/package.js).
 *
 * Every fixture is invented here: a synthetic SQLite collection (2 note types,
 * one cloze, 12 notes, new/learning/review/suspended cards, 5 revlog rows) and
 * a synthetic media map with one fake .mp3 and one fake .jpg. No real deck is
 * read, and nothing is written to disk.
 *
 * The zip writer and the protobuf encoders live here too: the reader must work
 * against bytes this test controls, not against another library's output.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { readAnkiPackage, sm2FromCard, mediaMime, stripAnki, decodeEntities, msOfDay, dayOf } from '../src/anki/package.js';
import { openZip } from '../src/anki/zip.js';
import { decodeMeta, decodeMediaEntries } from '../src/anki/protobuf.js';
import { loadSqlite } from '../src/anki/sqlite.js';
import { importCollection, packageWarnings } from '../src/anki/importer.js';
import { buildImport } from '../src/anki/import-deck.js';
import { createStorage, memoryDriver } from '../src/storage.js';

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

/** Minimal zip with one entry per file; `stored` writes uncompressed entries. */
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

// --------------------------------------------------------------- protobuf writer
const varint = (value) => {
  const out = [];
  let rest = value >>> 0;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
  return out;
};
const pbVarint = (field, value) => [...varint(field << 3), ...varint(value)];
const pbBytes = (field, bytes) => [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];

function encodeMeta(version) {
  return new Uint8Array(pbVarint(1, version));
}

function encodeMedia(entries) {
  const parts = [];
  for (const entry of entries) {
    const body = [
      ...pbBytes(1, new TextEncoder().encode(entry.name)),
      ...pbVarint(2, entry.data.length),
      ...pbBytes(3, new Uint8Array(20)),
    ];
    parts.push(pbBytes(1, body));
  }
  return new Uint8Array(parts.flat());
}

// ---------------------------------------------------------------- SQLite fixture
const CRT = 1_759_968_000; // seconds, a whole number of days: 20370 * DAY
const DAY = 86_400;

const DECKS = [
  { id: 1, name: 'Colección de prueba' },
  { id: 2, name: 'Colección de prueba::Submazo' },
];

const MODELS = [
  {
    id: 100,
    name: 'Palabra',
    type: 0,
    flds: [{ name: 'Key', ord: 0 }, { name: 'Hanzi', ord: 1 }, { name: 'Meaning', ord: 2 }],
    tmpls: [{ name: 'Tarjeta 1', ord: 0, qfmt: '<b>{{Hanzi}}</b>', afmt: '{{Meaning}}' }],
    css: '.card { font-size: 20px; }',
    tags: ['prueba'],
  },
  {
    id: 101,
    name: 'Hueco',
    type: 1,
    flds: [{ name: 'Text', ord: 0 }, { name: 'Extra', ord: 1 }, { name: 'Nota', ord: 2 }],
    tmpls: [{ name: 'Hueco', ord: 0, qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Extra}}' }],
    css: '.cloze { color: blue; }',
    tags: [],
  },
];

const nowSeconds = CRT + 200 * DAY;

/** 12 cards: 8 new, 2 learning, 1 review, 1 suspended. */
const CARDS = [
  ...Array.from({ length: 8 }, (_, index) => ({
    id: index + 1, nid: index + 1, did: index % 2 ? 2 : 1, ord: 0, type: 0, queue: 0,
    due: index, ivl: 0, factor: 0, reps: 0, lapses: 0, left: 0, odue: 0, data: '',
  })),
  { id: 9, nid: 9, did: 1, ord: 0, type: 1, queue: 1, due: nowSeconds + 600, ivl: 1, factor: 2500, reps: 1, lapses: 0, left: 0, odue: 0, data: '' },
  { id: 10, nid: 10, did: 1, ord: 0, type: 3, queue: 1, due: nowSeconds + 120, ivl: 10, factor: 2350, reps: 2, lapses: 1, left: 0, odue: 0, data: '' },
  { id: 11, nid: 11, did: 1, ord: 0, type: 2, queue: 2, due: 8, ivl: 8, factor: 2500, reps: 3, lapses: 1, left: 0, odue: 0, data: '{"s":3.2,"d":5.5}' },
  { id: 12, nid: 12, did: 2, ord: 0, type: 2, queue: -1, due: 10, ivl: 10, factor: 2500, reps: 4, lapses: 0, left: 0, odue: 0, data: '' },
];

const REVLOG = [
  { id: 1001, cid: 11, ease: 3, ivl: 8, lastIvl: 6, factor: 2500, time: 4200, type: 1 },
  { id: 1002, cid: 9, ease: 2, ivl: 1, lastIvl: 0, factor: 2500, time: 3000, type: 1 },
  { id: 1003, cid: 10, ease: 1, ivl: 1, lastIvl: 10, factor: 2350, time: 2500, type: 3 },
  { id: 1004, cid: 12, ease: 4, ivl: 10, lastIvl: 8, factor: 2500, time: 5000, type: 1 },
  { id: 1005, cid: 11, ease: 3, ivl: 6, lastIvl: 4, factor: 2400, time: 3800, type: 1 },
];

function noteFields(index) {
  if (index === 0) return ['k1', '<b>你好</b><br>[sound:saludo.mp3]<img src="dibujo.jpg">', 'hola &amp; adiós'];
  if (index === 1) return ['k2', 'La {{c1::capital}} de Francia', 'París'];
  return [`k${index + 1}`, `漢字${index + 1}`, `significado ${index + 1}`];
}

async function buildCollectionBytes({ schema = 11 } = {}) {
  const SQL = await loadSqlite();
  const db = new SQL.Database();
  if (schema === 11) {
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
      [CRT, JSON.stringify({ schedVer: 2, new: { perDay: 20 } }), JSON.stringify(Object.fromEntries(MODELS.map((m) => [m.id, m]))), JSON.stringify(Object.fromEntries(DECKS.map((d) => [d.id, d]))), '{}', '{}'],
    );
  } else {
    db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,
      dty integer, usn integer, ls integer, conf text)`);
    db.run('INSERT INTO col VALUES (1, ?, 0, 0, 18, 0, 0, 0, ?)', [CRT, JSON.stringify({ schedVer: 2, new: { perDay: 20 } })]);
    db.run('CREATE TABLE decks (id integer PRIMARY KEY, name text, mtime_secs integer, usn integer, common blob, kind blob)');
    for (const deck of DECKS) db.run('INSERT INTO decks VALUES (?, ?, 0, 0, x\'\', x\'\')', [deck.id, deck.name]);
    db.run(`CREATE TABLE notetypes (id integer PRIMARY KEY, name text, mtime_secs integer, usn integer, config blob)`);
    db.run(`CREATE TABLE fields (ntid integer, ord integer, mtime_secs integer, usn integer, name text, config blob)`);
    db.run(`CREATE TABLE templates (ntid integer, ord integer, mtime_secs integer, usn integer, name text, config blob)`);
    for (const model of MODELS) {
      db.run('INSERT INTO notetypes VALUES (?, ?, 0, 0, ?)', [model.id, model.name, JSON.stringify({ kind: model.type, css: model.css })]);
      for (const field of model.flds) db.run('INSERT INTO fields VALUES (?, ?, 0, 0, ?, ?)', [model.id, field.ord, field.name, '{}']);
      for (const template of model.tmpls) {
        db.run('INSERT INTO templates VALUES (?, ?, 0, 0, ?, ?)', [model.id, template.ord, template.name, JSON.stringify({ qfmt: template.qfmt, afmt: template.afmt })]);
      }
    }
  }

  if (schema === 18) {
    db.run(`CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
      tags text, flds text, sfld integer, csum integer, flags integer, data text)`);
    db.run(`CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer, mod integer,
      usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
      lapses integer, left integer, odue integer, odid integer, flags integer, data text)`);
    db.run(`CREATE TABLE revlog (id integer PRIMARY KEY, cid integer, usn integer, ease integer, ivl integer,
      lastIvl integer, factor integer, time integer, type integer)`);
  }

  for (let index = 0; index < 12; index += 1) {
    const mid = index === 1 ? 101 : 100;
    db.run('INSERT INTO notes VALUES (?, ?, ?, ?, 0, ?, ?, 0, 0, 0, \'\')', [
      index + 1, `guid-${index + 1}`, mid, 1, index === 8 ? 'leech dificil' : 'prueba', noteFields(index).join('\u001f'),
    ]);
  }
  for (const card of CARDS) {
    db.run(
      'INSERT INTO cards VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)',
      [card.id, card.nid, card.did, card.ord, card.type, card.queue, card.due, card.ivl, card.factor, card.reps, card.lapses, card.left, card.odue, card.data],
    );
  }
  for (const row of REVLOG) {
    db.run('INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)', [row.id, row.cid, row.ease, row.ivl, row.lastIvl, row.factor, row.time, row.type]);
  }
  const bytes = db.export();
  db.close();
  return new Uint8Array(bytes);
}

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

/** Legacy package: schema 11 JSON, deflated collection, stored plain media map. */
async function buildLegacyPackage() {
  const collection = await buildCollectionBytes({ schema: 11 });
  return buildZip(
    [
      { name: 'collection.anki2', data: collection },
      { name: 'media', data: new TextEncoder().encode(JSON.stringify({ 0: 'saludo.mp3', 1: 'dibujo.jpg' })) },
      { name: '0', data: MP3 },
      { name: '1', data: JPG },
    ],
    { stored: ['0', '1'] },
  );
}

/** Latest package: schema 18, anki21b + meta + protobuf media, all zstd. */
async function buildLatestPackage() {
  const collection = await buildCollectionBytes({ schema: 18 });
  const dummy = await buildCollectionBytes({ schema: 11 });
  const zstd = (bytes) => new Uint8Array(zlib.zstdCompressSync(bytes));
  return buildZip([
    { name: 'meta', data: encodeMeta(3) },
    { name: 'collection.anki21b', data: zstd(collection) },
    // The 50 KB dummy that new packages carry must lose against anki21b.
    { name: 'collection.anki2', data: dummy },
    { name: 'media', data: zstd(encodeMedia([{ name: 'saludo.mp3', data: MP3 }, { name: 'dibujo.jpg', data: JPG }])) },
    { name: '0', data: zstd(MP3) },
    { name: '1', data: zstd(JPG) },
  ]);
}

// ----------------------------------------------------------------------- tests
test('legacy .apkg: decks, models, notes, cards, revlog and media', async () => {
  const result = await readAnkiPackage(await buildLegacyPackage());
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  assert.equal(result.format, 'anki2');
  assert.equal(result.schemaVersion, 11);
  assert.equal(result.crt, CRT);
  assert.equal(result.crtMs, CRT * 1000);
  assert.equal(result.conf.new.perDay, 20);

  assert.deepEqual(result.decks.map((deck) => deck.name), ['Colección de prueba', 'Colección de prueba::Submazo']);
  assert.equal(result.decks[1].parent, 'Colección de prueba');
  assert.deepEqual(result.decks[1].path, ['Colección de prueba', 'Submazo']);

  assert.equal(result.models.length, 2);
  assert.equal(result.models[0].kind, 'normal');
  assert.deepEqual(result.models[0].fields.map((field) => field.name), ['Key', 'Hanzi', 'Meaning']);
  assert.equal(result.models[0].templates[0].qfmt, '<b>{{Hanzi}}</b>');
  assert.equal(result.models[0].css, '.card { font-size: 20px; }');
  assert.equal(result.models[1].kind, 'cloze');
  assert.equal(result.models[1].templates[0].afmt, '{{cloze:Text}}<br>{{Extra}}');

  assert.equal(result.notes.length, 12);
  assert.equal(result.notes[1].fields[1], 'La {{c1::capital}} de Francia');
  assert.deepEqual(result.notes[8].tags, ['leech', 'dificil']);
  assert.equal(result.cards.length, 12);
  assert.equal(result.revlog.length, 5);
  assert.deepEqual(result.revlog.map((row) => row.id), [1001, 1002, 1003, 1004, 1005]);

  assert.deepEqual(Object.keys(result.media).sort(), ['dibujo.jpg', 'saludo.mp3']);
  assert.equal(result.media['saludo.mp3'].entry, '0');
  assert.equal(result.media['saludo.mp3'].mime, 'audio/mpeg');
  assert.equal(result.media['dibujo.jpg'].mime, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await result.readMedia('saludo.mp3')), MP3);
  assert.deepEqual(new Uint8Array(await result.readMedia('dibujo.jpg')), JPG);
  assert.equal(result.stats.notes, 12);
  assert.equal(result.stats.media, 2);
});

test('latest .apkg: zstd anki21b + meta + protobuf media, dummy anki2 ignored', async () => {
  const bytes = await buildLatestPackage();
  const result = await readAnkiPackage(bytes);
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  assert.equal(result.format, 'anki21b');
  assert.equal(result.schemaVersion, 18);
  assert.equal(result.notes.length, 12);
  assert.equal(result.cards.length, 12);
  assert.equal(result.decks.length, 2);
  assert.deepEqual(result.models.map((model) => model.kind), ['normal', 'cloze']);
  assert.equal(result.models[1].fields[0].name, 'Text');
  assert.deepEqual(Object.keys(result.media).sort(), ['dibujo.jpg', 'saludo.mp3']);
  assert.equal(result.media['saludo.mp3'].compressed, true);
  assert.deepEqual(new Uint8Array(await result.readMedia('saludo.mp3')), MP3);
  assert.deepEqual(new Uint8Array(await result.readMedia('dibujo.jpg')), JPG);

  // The same bytes arriving as a Blob (File.slice path), plus eager media bytes.
  const fromBlob = await readAnkiPackage(new Blob([bytes]), { mediaBytes: true });
  assert.equal(fromBlob.ok, true);
  assert.equal(fromBlob.notes.length, 12);
  assert.deepEqual(new Uint8Array(fromBlob.media['saludo.mp3'].bytes), MP3);
});

test('schema 18: notetype and template config are protobuf; unknown formats are flagged', async () => {
  const SQL = await loadSqlite();
  const db = new SQL.Database();
  db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,
    dty integer, usn integer, ls integer, conf text)`);
  db.run('INSERT INTO col VALUES (1, ?, 0, 0, 18, 0, 0, 0, ?)', [CRT, '{}']);
  db.run('CREATE TABLE decks (id integer PRIMARY KEY, name text, mtime_secs integer, usn integer, common blob, kind blob)');
  db.run("INSERT INTO decks VALUES (1, 'Mazo', 0, 0, x'', x'')");
  db.run('CREATE TABLE notetypes (id integer PRIMARY KEY, name text, mtime_secs integer, usn integer, config blob)');
  db.run('CREATE TABLE fields (ntid integer, ord integer, mtime_secs integer, usn integer, name text, config blob)');
  db.run('CREATE TABLE templates (ntid integer, ord integer, mtime_secs integer, usn integer, name text, config blob)');
  // Cloze type: config.kind = 1 (varint), config.css = 3 (string).
  const clozeKind = new Uint8Array([...pbVarint(1, 1), ...pbBytes(3, new TextEncoder().encode('.cloze{color:blue}')), ...pbVarint(2, 0)]);
  // The valid template: config.q_format = 1, config.a_format = 2.
  const clozeTemplate = new Uint8Array([
    ...pbBytes(1, new TextEncoder().encode('{{cloze:Text}}')),
    ...pbBytes(2, new TextEncoder().encode('{{cloze:Text}}<br>{{Extra}}')),
  ]);
  db.run('INSERT INTO notetypes VALUES (200, ?, 0, 0, ?)', ['Hueco', clozeKind]);
  db.run('INSERT INTO fields VALUES (200, 0, 0, 0, ?, x\'\')', ['Text']);
  db.run('INSERT INTO fields VALUES (200, 1, 0, 0, ?, x\'\')', ['Extra']);
  db.run('INSERT INTO templates VALUES (200, 0, 0, 0, ?, ?)', ['Hueco', clozeTemplate]);
  // A broken note type: config that is not valid protobuf, no readable faces.
  db.run('INSERT INTO notetypes VALUES (201, ?, 0, 0, ?)', ['Roto', new Uint8Array([0xff, 0xff, 0xff])]);
  db.run('INSERT INTO fields VALUES (201, 0, 0, 0, ?, x\'\')', ['Front']);
  db.run('INSERT INTO templates VALUES (201, 0, 0, 0, ?, ?)', ['Roto', new Uint8Array([0xff, 0xff])]);
  db.run(`CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
    tags text, flds text, sfld integer, csum integer, flags integer, data text)`);
  db.run(`CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer, mod integer,
    usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
    lapses integer, left integer, odue integer, odid integer, flags integer, data text)`);
  db.run("INSERT INTO notes VALUES (1, 'g1', 200, 1, 0, '', ?, 0, 0, 0, '')", ['La {{c1::capital}} de Francia\u001fnota']);
  db.run("INSERT INTO notes VALUES (2, 'g2', 201, 1, 0, '', ?, 0, 0, 0, '')", ['texto\u001f']);
  db.run("INSERT INTO cards VALUES (1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')");
  db.run("INSERT INTO cards VALUES (2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '')");
  const collection = new Uint8Array(db.export());
  db.close();

  const result = await readAnkiPackage(buildZip([
    { name: 'meta', data: encodeMeta(3) },
    { name: 'collection.anki21b', data: new Uint8Array(zlib.zstdCompressSync(collection)) },
  ]));
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  const cloze = result.models.find((model) => model.id === 200);
  assert.equal(cloze.kind, 'cloze', 'kind comes from the protobuf config');
  assert.equal(cloze.css, '.cloze{color:blue}', 'css comes from the protobuf config');
  assert.equal(cloze.templates[0].qfmt, '{{cloze:Text}}');
  assert.equal(cloze.templates[0].afmt, '{{cloze:Text}}<br>{{Extra}}');
  assert.equal(cloze.unsupported, false);
  const broken = result.models.find((model) => model.id === 201);
  assert.equal(broken.unsupported, true, 'an unknown config is flagged, not imported empty');
  assert.deepEqual(packageWarnings(result).unsupportedModels, ['Roto']);

  const { cards } = buildImport(result, { collectionId: 'c1', name: 'x', now: 1 });
  assert.equal(cards.length, 1, 'only the readable note type yields cards');
  assert.equal(cards[0].anki.modelId, 200);
  assert.match(cards[0].ankiFront, /\[\.\.\.\]/u);
  assert.match(cards[0].ankiBack, /capital/);
});

test('the output budget stops a package that would expand too much, before any write', async () => {
  // A zip entry can be tiny compressed and big decompressed: openZip refuses
  // it from the declared sizes, before anything is materialised.
  const bomb = buildZip([{ name: 'collection.anki2', data: new Uint8Array(4096) }]);
  await assert.rejects(openZip(bomb, { maxOutputBytes: 100 }), /expand past|expands to/);

  // The zstd collection is not in the zip directory, so the reader budgets the
  // real decompressed bytes too; a failed read leaves the deck untouched.
  const latest = await buildLatestPackage();
  const refused = await readAnkiPackage(latest, { maxOutputBytes: 1024 });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'too-large');
  const store = createStorage(memoryDriver());
  await assert.rejects(importCollection(refused, { store }), /failed to read/);
  assert.equal((await store.list('srs')).length, 0, 'nothing was written');
});

test('the zip reader handles stored and deflated entries', async () => {
  const bytes = await buildLegacyPackage();
  const zip = await openZip(bytes);
  assert.ok(zip.has('collection.anki2'));
  assert.ok(!zip.has('nope'));
  assert.deepEqual(new Uint8Array(await zip.read('0')), MP3);
  assert.ok((await zip.read('collection.anki2')).length > 1000);
  // maxBytes is honoured before anything is read.
  const tooBig = await readAnkiPackage(bytes, { maxBytes: 10 });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.error.code, 'too-large');
});

test('malformed packages return a clear error, never throw', async () => {
  const corrupt = await readAnkiPackage(new Uint8Array([1, 2, 3, 4, 5]));
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.error.code, 'not-a-zip');

  const noCollection = await readAnkiPackage(buildZip([{ name: 'README.txt', data: new TextEncoder().encode('nada') }]));
  assert.equal(noCollection.ok, false);
  assert.equal(noCollection.error.code, 'no-collection');

  const notSqlite = await readAnkiPackage(buildZip([{ name: 'collection.anki2', data: new TextEncoder().encode('not a database') }]));
  assert.equal(notSqlite.ok, false);
  assert.equal(notSqlite.error.code, 'sqlite-failed');
  assert.match(notSqlite.error.message, /database/i);

  const SQL = await loadSqlite();
  const empty = new SQL.Database();
  empty.run('CREATE TABLE otra (x integer)');
  const emptyBytes = empty.export();
  empty.close();
  const emptyDb = await readAnkiPackage(buildZip([{ name: 'collection.anki2', data: new Uint8Array(emptyBytes) }]));
  assert.equal(emptyDb.ok, false);
  assert.equal(emptyDb.error.code, 'empty-db');

  const unknownMeta = await readAnkiPackage(buildZip([
    { name: 'meta', data: encodeMeta(9) },
    { name: 'collection.anki21b', data: new Uint8Array(zlib.zstdCompressSync(new Uint8Array([0]))) },
  ]));
  assert.equal(unknownMeta.ok, false);
  assert.equal(unknownMeta.error.code, 'unsupported-version');
});

test('planning converts to the SM-2 terms of src/srs.js', async () => {
  const result = await readAnkiPackage(await buildLegacyPackage());
  assert.equal(result.ok, true);
  const byId = new Map(result.cards.map((card) => [card.id, card]));

  const newCard = sm2FromCard(byId.get(1), { crt: CRT });
  assert.equal(newCard.learning, true);
  assert.equal(newCard.suspended, false);
  assert.equal(newCard.due, null); // the importer decides when a new card enters
  assert.equal(newCard.ease, 2.5); // no factor yet -> default

  const learning = sm2FromCard(byId.get(9), { crt: CRT });
  assert.equal(learning.learning, true);
  assert.equal(learning.due, (nowSeconds + 600) * 1000);
  assert.equal(learning.interval, 1 / 1440);

  const review = sm2FromCard(byId.get(11), { crt: CRT });
  assert.equal(review.learning, false);
  assert.equal(review.interval, 8);
  assert.equal(review.ease, 2.5);
  assert.equal(review.due, msOfDay(8, CRT * 1000));
  assert.equal(dayOf(review.due, CRT * 1000), 8);
  assert.equal(review.reps, 3);
  assert.equal(review.lapses, 1);
  assert.deepEqual(review.fsrs, { s: 3.2, d: 5.5 });

  const suspended = sm2FromCard(byId.get(12), { crt: CRT });
  assert.equal(suspended.suspended, true);
  assert.equal(suspended.interval, 10);

  assert.equal(sm2FromCard({ type: 2, queue: 2, ivl: 1, factor: 500 }, { crt: CRT }).ease, 1.3);
});

test('stripAnki: markup, entities, sounds and images', () => {
  assert.deepEqual(stripAnki('<b>你好</b><br>[sound:saludo.mp3]<img src="dibujo.jpg">'), {
    text: '你好',
    sounds: ['saludo.mp3'],
    images: ['dibujo.jpg'],
  });
  assert.equal(stripAnki('hola &amp; adiós &iquest;qué?').text, 'hola & adiós ¿qué?');
  assert.equal(stripAnki('&#20320;&#x597D;').text, '你好');
  assert.equal(stripAnki('uno<div>dos</div><p>tres</p>').text, 'uno dos tres');
  assert.equal(stripAnki('{{c1::capital}}').text, '{{c1::capital}}');
  assert.equal(decodeEntities('&ntilde;&nbsp;x'), 'ñ x');
  assert.equal(mediaMime('audio.MP3'), 'audio/mpeg');
  assert.equal(mediaMime('raro.xyz'), 'application/octet-stream');
});

test('protobuf helpers read the fields the package format uses', () => {
  assert.equal(decodeMeta(encodeMeta(3)).version, 3);
  const entries = decodeMediaEntries(encodeMedia([{ name: 'a.mp3', data: MP3 }]));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'a.mp3');
  assert.equal(entries[0].size, MP3.length);
});

test('performance: 5.000 notes read in under 3 seconds in Node', async () => {
  const SQL = await loadSqlite();
  const db = new SQL.Database();
  db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,
    dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text)`);
  db.run('INSERT INTO col VALUES (1, ?, 0, 0, 11, 0, 0, 0, \'{}\', ?, ?, \'{}\', \'{}\')', [CRT, JSON.stringify(Object.fromEntries(MODELS.map((m) => [m.id, m]))), JSON.stringify(Object.fromEntries(DECKS.map((d) => [d.id, d])))] );
  db.run(`CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
    tags text, flds text, sfld integer, csum integer, flags integer, data text)`);
  db.run(`CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer, mod integer,
    usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
    lapses integer, left integer, odue integer, odid integer, flags integer, data text)`);
  db.run('CREATE TABLE revlog (id integer PRIMARY KEY, cid integer, usn integer, ease integer, ivl integer, lastIvl integer, factor integer, time integer, type integer)');
  const insertNote = db.prepare('INSERT INTO notes VALUES (?, ?, ?, 0, 0, \'\', ?, 0, 0, 0, \'\')');
  const insertCard = db.prepare('INSERT INTO cards VALUES (?, ?, 1, 0, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, \'\')');
  for (let index = 1; index <= 5000; index += 1) {
    insertNote.run([index, `g${index}`, 100, `漢字${index}\u001f${index}\u001fsignificado`]);
    insertCard.run([index, index, index]);
  }
  insertNote.free();
  insertCard.free();
  const big = new Uint8Array(db.export());
  db.close();

  const zip = buildZip([{ name: 'collection.anki2', data: big }]);
  const started = Date.now();
  const result = await readAnkiPackage(zip);
  const elapsed = Date.now() - started;
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error));
  assert.equal(result.notes.length, 5000);
  assert.equal(result.cards.length, 5000);
  assert.ok(elapsed < 3000, `5000 notes took ${elapsed} ms`);
});
