/**
 * anki-roundtrip.test.mjs — property check: export to .apkg and import back
 * must keep the review state of every card (synthetic cards only).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readAnkiPackage, dayOf, msOfDay, ROLLOVER_HOUR } from '../src/anki/package.js';
import { createMediaStore } from '../src/anki/media-store.js';
import { createStorage, memoryDriver } from '../src/storage.js';
import { makeCard, grade, isNewCard } from '../src/srs.js';
import { importCollection } from '../src/anki/importer.js';
import { exportPackage, guidFor } from '../src/anki/exporter.js';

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
  assert.equal(copy.firstReviewedAt, original.firstReviewedAt, `${label} firstReviewedAt`);
  assert.equal(copy.lastReviewed, original.lastReviewed, `${label} lastReviewed`);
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
