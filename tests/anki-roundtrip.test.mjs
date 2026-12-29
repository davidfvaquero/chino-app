/**
 * anki-roundtrip.test.mjs — property check: export to .apkg and import back
 * must keep the review state of every card (synthetic cards only).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readAnkiPackage, dayOf, msOfDay, ROLLOVER_HOUR, revlogTimeOf } from '../src/anki/package.js';
import { loadSqlite } from '../src/anki/sqlite.js';
import { buildZip } from '../src/anki/zip-write.js';
import { createMediaStore } from '../src/anki/media-store.js';
import { createStorage, memoryDriver } from '../src/storage.js';
import { makeCard, grade, isNewCard } from '../src/srs.js';
import { importCollection } from '../src/anki/importer.js';
import { exportPackage, guidFor } from '../src/anki/exporter.js';
import { renderNote } from '../src/anki/template.js';

const DAY = 86_400_000;
const TZ_LIST = ['UTC', 'Europe/Madrid', 'America/Los_Angeles'];

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function localTime(year, month, day, hour, minute, second, ms = 0) {
  return new Date(year, month, day, hour, minute, second, ms).getTime();
}

function buildCards(seed = 42, count = 200) {
  const random = seededRandom(seed);
  const states = ['new', 'learning', 'review', 'relearning', 'suspended'];
  const cards = [];
  let tick = 0;
  const stamp = (dayOffset, hour, minute, second) => (
    localTime(2026, 11, 29 + dayOffset, hour, minute, second, 0) + tick++
  );
  const answer = (card, rating, at) => {
    const wasNew = isNewCard(card);
    const next = { ...grade(card, rating, at), reviews: (card.reviews ?? 0) + 1 };
    if (wasNew) next.firstReviewedAt = at;
    return next;
  };
  for (let index = 0; index < count; index += 1) {
    const state = states[index % states.length];
    const day = Math.floor(random() * 40);
    const hour = index % 2 ? 3 : 23;
    const minute = index % 2 ? 30 : 30;
    const addedAt = stamp(day, hour, minute, 0);
    let card = makeCard({ id: index, hanzi: `丙${index}`, pinyin: `bǐng ${index}`, english: [`item ${index}`] }, addedAt);
    const firstRating = index % 2 ? 'again' : 'hard';
    if (state === 'new') {
      // untouched
    } else if (state === 'learning') {
      card = answer(card, firstRating, stamp(day, hour, minute, 1));
    } else if (state === 'review') {
      card = answer(card, 'good', stamp(day, 23, 30, 2));
      const extra = 1 + Math.floor(random() * 3);
      for (let step = 0; step < extra; step += 1) {
        const rating = random() < 0.3 ? 'easy' : 'good';
        card = answer(card, rating, stamp(day + step + 1, step % 2 ? 3 : 23, 30, 3 + step));
      }
    } else if (state === 'relearning') {
      card = answer(card, 'good', stamp(day, 23, 30, 4));
      card = answer(card, 'good', stamp(day + 2, 3, 30, 5));
      card = answer(card, 'again', stamp(day + 5, 3, 30, 6));
    } else if (state === 'suspended') {
      if (index % 2) {
        card = answer(card, 'good', stamp(day, 23, 30, 7));
      }
      card = { ...card, suspended: true };
    }
    card = { ...card, suspended: Boolean(card.suspended || state === 'suspended') };
    cards.push(card);
  }
  return cards;
}

function compareCard(original, copy, crtMs) {
  const label = `card ${original.id}`;
  assert.equal(copy.suspended, Boolean(original.suspended), `${label} suspended`);
  assert.equal(copy.learning, original.learning, `${label} learning`);
  // `revlog.id` is epoch ms; reviews that share a millisecond (two collections
  // exported together) get the smallest +1 ms shift, so allow that tie offset.
  assert.ok(Math.abs(copy.firstReviewedAt - original.firstReviewedAt) <= 5, `${label} firstReviewedAt`);
  assert.ok(Math.abs(copy.lastReviewed - original.lastReviewed) <= 5, `${label} lastReviewed`);
  assert.equal(copy.reviews, original.reviews, `${label} reviews`);
  assert.equal(copy.reps, original.reps, `${label} reps`);
  assert.equal(copy.lapses, original.lapses, `${label} lapses`);
  assert.equal(copy.interval, original.interval, `${label} interval`);
  assert.ok(Math.abs(copy.ease - original.ease) < 1e-9, `${label} ease ${copy.ease} vs ${original.ease}`);
  if (original.learning && !isNewCard(original)) {
    assert.ok(Math.abs(copy.due - original.due) <= 60_000, `${label} learning due ${copy.due} vs ${original.due}`);
  } else if (!original.learning && !isNewCard(original)) {
    // Same Anki study day (same 04:00 rollover), not necessarily the same hour.
    assert.equal(dayOf(copy.due, original.due, ROLLOVER_HOUR), 0, `${label} review due day ${copy.due} vs ${original.due}`);
    assert.equal(copy.due, msOfDay(dayOf(original.due, crtMs, ROLLOVER_HOUR), crtMs, ROLLOVER_HOUR), `${label} due at rollover`);
  }
}

async function roundtripForTimezone(tz) {
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    const cards = buildCards();
    assert.equal(cards.length, 200);
    const exportNow = localTime(2026, 11, 29, 23, 30, 0);
    const media = { listCollections: async () => [], getBlob: async () => null };
    const exported = await exportPackage({ cards, media, now: exportNow });
    const reread = await readAnkiPackage(exported.bytes);
    assert.equal(reread.ok, true, reread.ok ? '' : JSON.stringify(reread.error));
    assert.equal(reread.crt, Math.floor(msOfDay(0, exportNow, ROLLOVER_HOUR) / 1000), 'crt is a local 04:00 rollover');

    const store = createStorage(memoryDriver());
    const mediaStore = createMediaStore();
    const summary = await importCollection(reread, { name: 'Propiedad', now: exportNow + DAY, store, media: mediaStore });
    assert.equal(summary.added, 200);
    const copies = (await store.list('srs')).map((row) => row.value);
    assert.equal(copies.length, 200);
    const byGuid = new Map(copies.map((card) => [card.anki.noteGuid, card]));
    for (const original of cards) {
      const copy = byGuid.get(guidFor(original.id));
      assert.ok(copy, `missing card ${original.id}`);
      compareCard(original, copy, reread.crt * 1000);
    }

    // Re-importing the same package does not duplicate revlog stats.
    const statsBefore = (await store.list('progress')).map((row) => row.value).reduce((sum, row) => sum + Number(row.reviews ?? 0), 0);
    const again = await importCollection(reread, {
      name: 'Propiedad', now: exportNow + 2 * DAY, store, media: mediaStore, targetCollectionId: summary.collectionId,
    });
    assert.equal(again.cancelled, false);
    const statsAfter = (await store.list('progress')).map((row) => row.value).reduce((sum, row) => sum + Number(row.reviews ?? 0), 0);
    assert.equal(statsAfter, statsBefore, 'revlog not duplicated on re-import');
  } finally {
    process.env.TZ = previous;
  }
}

test('export -> import keeps every card field across timezones (200 cards each)', async () => {
  for (const tz of TZ_LIST) await roundtripForTimezone(tz);
});

test('control case: 3 new cards rated again/hard/good keep state and 3 revlog rows', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Europe/Madrid';
  try {
    const start = localTime(2026, 11, 29, 15, 0, 0);
    const cards = [];
    for (let i = 0; i < 3; i += 1) {
      let card = makeCard({ id: 100 + i, hanzi: `卡${i}`, pinyin: `kǎ ${i}`, english: [`card ${i}`] }, start);
      const rating = ['again', 'hard', 'good'][i];
      const wasNew = isNewCard(card);
      card = { ...grade(card, rating, start + i * 1000), reviews: 1 };
      if (wasNew) card.firstReviewedAt = start + i * 1000;
      cards.push(card);
    }
    const media = { listCollections: async () => [], getBlob: async () => null };
    const exported = await exportPackage({ cards, media, now: start + 5000 });
    assert.equal(exported.stats.revlog, 3);
    const reread = await readAnkiPackage(exported.bytes);
    // Read straight from the SQLite column: a known review id is its epoch ms.
    const reviewInstants = new Set(cards.flatMap((card) => [card.lastReviewed, card.firstReviewedAt]));
    for (const row of reread.revlog) {
      assert.ok(reviewInstants.has(row.id), `revlog id ${row.id} is the raw epoch ms`);
    }
    const store = createStorage(memoryDriver());
    const mediaStore = createMediaStore();
    const summary = await importCollection(reread, { name: 'Control', now: start + 6000, store, media: mediaStore });
    assert.equal(summary.added, 3);
    const copies = (await store.list('srs')).map((row) => row.value);
    const byGuid = new Map(copies.map((card) => [card.anki.noteGuid, card]));
    for (const original of cards) {
      const copy = byGuid.get(guidFor(original.id));
      assert.ok(copy);
      assert.equal(copy.lastReviewed, original.lastReviewed);
      assert.equal(copy.firstReviewedAt, original.firstReviewedAt);
      assert.equal(copy.reviews, original.reviews);
      assert.equal(copy.reps, original.reps);
      assert.equal(copy.lapses, original.lapses);
      assert.equal(copy.learning, original.learning);
      assert.equal(copy.interval, original.interval);
      assert.ok(Math.abs(copy.ease - original.ease) < 1e-9);
      if (original.learning) assert.ok(Math.abs(copy.due - original.due) <= 60_000);
      else assert.equal(dayOf(copy.due, original.due), 0);
    }
  } finally {
    process.env.TZ = previous;
  }
});

/**
 * Minimal legacy package: `count` notes/cards whose numeric note and card ids
 * are the SAME in every package (only the note guids differ), which is what
 * Anki writes when two decks are exported on the same day.
 */
async function syntheticPackage({ name, crt, count = 6, baseId }) {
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
  const models = {
    101: {
      id: 101, name: 'QA Basic', type: 0, css: '',
      flds: [{ name: 'Front', ord: 0 }, { name: 'Back', ord: 1 }],
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr>{{Back}}' }],
    },
  };
  const decks = { 11: { id: 11, name } };
  db.run('INSERT INTO col VALUES (1, ?, 0, 0, 11, 0, 0, 0, ?, ?, ?, ?, ?)', [
    crt, '{"schedVer":2}', JSON.stringify(models), JSON.stringify(decks), '{}', '{}',
  ]);
  const nowSec = crt + 200 * 86400;
  for (let i = 0; i < count; i += 1) {
    const noteId = baseId + i;
    const cardId = baseId + 500000 + i;
    const [type, queue, due, ivl, reps] = i < 2 ? [0, 0, i, 0, 0]
      : i < 4 ? [2, 2, 130, 7, 4] : [1, 1, nowSec, 0, 1];
    db.run("INSERT INTO notes VALUES (?, ?, 101, ?, 0, ' qa ', ?, ?, 0, 0, '')", [
      noteId, `${name}-${i}`, crt, `QA ${i}\u001fBack ${i}`, `QA ${i}`,
    ]);
    db.run("INSERT INTO cards VALUES (?, ?, 11, 0, ?, 0, ?, ?, ?, ?, 2500, ?, 0, 0, 0, 0, 0, '')", [
      cardId, noteId, crt, type, queue, due, ivl, reps,
    ]);
    if (i >= 2 && i < 4) {
      // Same numeric id in both packages (only the notes' guids differ).
      db.run('INSERT INTO revlog VALUES (?, ?, 0, 3, 7, 3, 2500, 1000, 1)', [
        (crt + 90 * 86400) * 1000 + i, cardId,
      ]);
    }
  }
  const bytes = buildZip([
    { name: 'collection.anki2', data: new Uint8Array(db.export()) },
    { name: 'media', data: new TextEncoder().encode('{}') },
  ]);
  db.close();
  return bytes;
}

test('two collections sharing numeric note/card ids export as 12 cards and come back field by field', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Europe/Madrid';
  try {
    const crt = 1_700_000_000; // same day for both packages
    const baseId = crt + 86400;
    const [pkgA, pkgB] = await Promise.all([
      syntheticPackage({ name: 'Colección A', crt, baseId }),
      syntheticPackage({ name: 'Colección B', crt, baseId }),
    ]);
    const readA = await readAnkiPackage(pkgA);
    const readB = await readAnkiPackage(pkgB);
    assert.equal(readA.ok, true);
    assert.equal(readB.ok, true);
    assert.equal(readA.cards.length, 6);

    const now = localTime(2026, 11, 29, 12, 0, 0);
    const store = createStorage(memoryDriver());
    const media = createMediaStore();
    await importCollection(readA, { name: 'Colección A', now, store, media });
    await importCollection(readB, { name: 'Colección B', now: now + 1000, store, media });
    const originals = (await store.list('srs')).map((row) => row.value);
    assert.equal(originals.length, 12);

    // The regression: identical numeric ids used to hit cards.id UNIQUE.
    const exported = await exportPackage({ store, media, now: now + DAY });
    assert.equal(exported.stats.cards, 12);
    const reread = await readAnkiPackage(exported.bytes);
    assert.equal(reread.ok, true, reread.ok ? '' : JSON.stringify(reread.error));
    assert.equal(reread.cards.length, 12);
    assert.equal(new Set(reread.cards.map((card) => card.id)).size, 12, 'card ids are unique');
    assert.equal(new Set(reread.notes.map((note) => note.id)).size, 12, 'note ids are unique');
    assert.equal(new Set(reread.revlog.map((row) => row.id)).size, reread.revlog.length, 'revlog ids are unique');
    assert.equal(reread.revlog.length, 4, 'one history row per reviewed card');

    const copiesStore = createStorage(memoryDriver());
    const copiesMedia = createMediaStore();
    const summary = await importCollection(reread, { name: 'Exportado', now: now + 2 * DAY, store: copiesStore, media: copiesMedia });
    assert.equal(summary.added, 12);
    const copies = (await copiesStore.list('srs')).map((row) => row.value);
    assert.equal(copies.length, 12);
    const byNote = new Map(copies.map((card) => [`${card.anki.noteGuid}:${card.anki.ord}`, card]));
    for (const original of originals) {
      const copy = byNote.get(`${original.anki.noteGuid}:${original.anki.ord}`);
      assert.ok(copy, `missing ${original.anki.noteGuid}`);
      compareCard(original, copy, reread.crt * 1000);
      assert.equal(copy.ankiFront, original.ankiFront);
      assert.equal(copy.ankiBack, original.ankiBack);
      assert.equal(copy.deckName, original.deckName);
    }
  } finally {
    process.env.TZ = previous;
  }
});

test('two reviews in the same millisecond keep their exact timestamps after a round trip', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Europe/Madrid';
  try {
    const at = localTime(2026, 11, 29, 15, 0, 0, 123);
    const cards = [];
    for (let i = 0; i < 2; i += 1) {
      let card = makeCard({ id: 900 + i, hanzi: `同${i}`, pinyin: `tóng ${i}`, english: [`same ${i}`] }, at - 5000);
      const wasNew = isNewCard(card);
      card = { ...grade(card, 'good', at), reviews: 1 };
      if (wasNew) card.firstReviewedAt = at;
      cards.push(card);
    }
    const media = { listCollections: async () => [], getBlob: async () => null };
    const exported = await exportPackage({ cards, media, now: at + 1000 });
    const reread = await readAnkiPackage(exported.bytes);
    assert.equal(reread.ok, true, reread.ok ? '' : JSON.stringify(reread.error));
    assert.equal(reread.revlog.length, 2);
    assert.equal(new Set(reread.revlog.map((row) => row.id)).size, 2, 'revlog ids are unique');
    // The column itself (read straight from SQLite) must hold Anki's unit:
    // epoch milliseconds, not a private `ms * 1000 + n` encoding.
    for (const row of reread.revlog) {
      assert.ok(Number.isSafeInteger(row.id), 'revlog id is an integer');
      assert.ok(Math.abs(row.id - at) <= 1, `revlog id ${row.id} is within 1 ms of ${at}`);
      assert.ok(Math.abs(revlogTimeOf(row.id) - at) <= 1, 'id reads back as the review instant');
    }

    const store = createStorage(memoryDriver());
    const mediaStore = createMediaStore();
    await importCollection(reread, { name: 'Mismo ms', now: at + 2000, store, media: mediaStore });
    const copies = (await store.list('srs')).map((row) => row.value);
    assert.equal(copies.length, 2);
    const byGuid = new Map(copies.map((card) => [card.anki.noteGuid, card]));
    for (const original of cards) {
      const copy = byGuid.get(guidFor(original.id));
      assert.ok(copy, `missing ${original.id}`);
      // A tie gets the smallest +1 ms shift in `revlog.id` (Anki's column is
      // milliseconds), so the round trip keeps the instant to within 1 ms.
      assert.ok(Math.abs(copy.lastReviewed - at) <= 1, `card ${original.id} lastReviewed`);
      assert.ok(Math.abs(copy.firstReviewedAt - at) <= 1, `card ${original.id} firstReviewedAt`);
    }
  } finally {
    process.env.TZ = previous;
  }
});

test('two collections with the same mid export separate note types, not one', async () => {
  const at = localTime(2026, 11, 29, 19, 0, 0);
  const model = (qfmt, afmt, field) => ({
    500: { id: 500, name: `Tipo ${qfmt}`, kind: 'normal', fields: [{ name: field, ord: 0 }], templates: [{ name: 'Card 1', ord: 0, qfmt, afmt }], css: '' },
  });
  const collection = (id, guid, field, qfmt, afmt) => ({
    id, name: id, models: model(qfmt, afmt, field),
    notes: [{ id: 1, guid, mid: 500, mod: 1, tags: [], fields: ['texto'] }],
    revlog: [], decks: [],
  });
  const recordA = collection('cA', 'guid-a', 'Front', '<b>{{Front}}</b>', 'A:{{Front}}');
  const recordB = collection('cB', 'guid-b', 'Back', '<i>{{Back}}</i>', 'B:{{Back}}');
  const cards = [
    { ...makeCard({ id: 'a', hanzi: '甲' }, at), anki: { collectionId: 'cA', noteGuid: 'guid-a', ord: 0, cardId: 7001, modelId: 500 }, deckName: 'cA' },
    { ...makeCard({ id: 'b', hanzi: '乙' }, at), anki: { collectionId: 'cB', noteGuid: 'guid-b', ord: 0, cardId: 7002, modelId: 500 }, deckName: 'cB' },
  ];
  const media = { listCollections: async () => [recordA, recordB], getBlob: async () => null };
  const exported = await exportPackage({ cards, media, now: at + 1000 });
  const reread = await readAnkiPackage(exported.bytes);
  assert.equal(reread.ok, true);
  assert.equal(reread.notes.length, 2);
  const [noteA, noteB] = ['guid-a', 'guid-b'].map((guid) => reread.notes.find((note) => note.guid === guid));
  assert.notEqual(noteA.mid, noteB.mid, 'each collection keeps its own note type');
  const face = (note) => {
    const model2 = reread.models.find((entry) => entry.id === note.mid);
    const model3 = { type: 0, flds: model2.fields, tmpls: model2.templates };
    const note3 = { flds: note.fields, tags: note.tags, deckName: '' };
    return `${renderNote({ model: model3, note: note3, side: 'front' }).html} ${renderNote({ model: model3, note: note3, side: 'back' }).html}`;
  };
  // Both faces, not just the card count: A is bold, B is italic.
  assert.match(face(noteA), /<b>texto<\/b>/);
  assert.match(face(noteA), /A:texto/);
  assert.match(face(noteB), /<i>texto<\/i>/);
  assert.match(face(noteB), /B:texto/);
});

test('a phrase whose only meaning is Spanish keeps it after export and reimport', async () => {
  const at = localTime(2026, 11, 29, 18, 0, 0);
  const base = makeCard(
    { id: 777, hanzi: '我很高兴', pinyin: 'wǒ hěn gāoxìng', english: [], meaningEs: ['Estoy muy contento'], kind: 'phrase' },
    at - DAY,
  );
  const card = { ...grade(base, 'good', at), reviews: 1, firstReviewedAt: at };
  const media = { listCollections: async () => [], getBlob: async () => null };
  const exported = await exportPackage({ cards: [card], media, now: at + 1000 });
  const reread = await readAnkiPackage(exported.bytes);
  assert.equal(reread.ok, true);
  const note = reread.notes[0];
  // The Spanish meaning is a real field of the exported note, so it shows in
  // Anki outside this app...
  assert.equal(note.fields[5], 'Estoy muy contento');
  const model = reread.models.find((entry) => entry.name === 'Chino app');
  const back = renderNote({
    model: { type: 0, flds: model.fields, tmpls: model.templates },
    note: { flds: note.fields, tags: note.tags, deckName: 'Chino app' },
    side: 'back',
  });
  assert.match(back.html, /Estoy muy contento/);

  // ...and comes back as the same phrase card, with its type and progress.
  const store = createStorage(memoryDriver());
  await importCollection(reread, { name: 'Frase', now: at + 2000, store, media: createMediaStore() });
  const [copy] = (await store.list('srs')).map((row) => row.value);
  assert.equal(copy.kind, 'phrase');
  assert.deepEqual(copy.meaningEs, ['Estoy muy contento']);
  assert.equal(copy.hanzi, '我很高兴');
  assert.equal(copy.learning, false);
  assert.equal(copy.reviews, 1);
  compareCard(card, copy, reread.crt * 1000);
});

test('dayOf / msOfDay round-trip around the 04:00 rollover in each timezone', () => {
  const previous = process.env.TZ;
  try {
    for (const tz of TZ_LIST) {
      process.env.TZ = tz;
      const crt = localTime(2026, 11, 29, 4, 0, 0);
      for (const [hour, minute] of [[23, 30], [3, 30], [4, 0]]) {
        const at = localTime(2026, 12, 2, hour, minute, 0);
        const day = dayOf(at, crt);
        const back = msOfDay(day, crt);
        assert.equal(dayOf(back, crt), day, `${tz} ${hour}:${minute} day`);
        assert.equal(msOfDay(day, crt), back, `${tz} ${hour}:${minute} inverse`);
        assert.equal(dayOf(back, at, ROLLOVER_HOUR), dayOf(back, at), `${tz} ${hour}:${minute} same day`);
      }
      // 03:30 belongs to the previous study day; 04:00 starts the next one.
      const crtDay = localTime(2026, 11, 29, 4, 0, 0);
      assert.equal(dayOf(localTime(2026, 11, 30, 3, 30, 0), crtDay), 0);
      assert.equal(dayOf(localTime(2026, 11, 30, 4, 0, 0), crtDay), 1);
      assert.equal(dayOf(localTime(2026, 11, 29, 23, 30, 0), crtDay), 0);
    }
  } finally {
    process.env.TZ = previous;
  }
});
