// Review session behaviour: daily cap of new cards, same-session relearning,
// distinct real intervals on a new card, and safe migration of old decks.
// Pure logic with an injected clock (`now`), no browser:
//   node --test tests/review-session.test.mjs  (or `npm test`).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeck,
  grade,
  newCardState,
  makeCard,
  isNewCard,
  isLearningCard,
  LEARN_STEPS,
  GRADUATE_DAYS,
  DAY_MS,
} from '../src/srs.js';
import {
  buildQueue,
  applyAnswer,
  countNewToday,
  relearnGap,
  DEFAULT_NEW_PER_DAY,
  RELEARN_MIN,
  RELEARN_MAX,
} from '../src/review-queue.js';
import { memoryDriver, createStorage } from '../src/storage.js';
import { addLessonToReview } from '../src/learn/lessons.js';

const T0 = 1_700_000_000_000; // fixed reference instant
const MIN = 60_000;

const newCard = (id, overrides = {}) => ({
  ...makeCard({ id, hanzi: id, pinyin: 'pīn', english: [id] }, T0),
  id,
  ...overrides,
});

// --------------------------------------------------------------- intervals

test('new card: the four ratings schedule distinct real intervals (1 min / 10 min / 1 d / 4 d)', () => {
  const card = newCard('a');
  const again = grade(card, 'again', T0);
  const hard = grade(card, 'hard', T0);
  const good = grade(card, 'good', T0);
  const easy = grade(card, 'easy', T0);

  assert.equal(LEARN_STEPS.again, 1);
  assert.equal(LEARN_STEPS.hard, 10);
  assert.equal(GRADUATE_DAYS.good, 1);
  assert.equal(GRADUATE_DAYS.easy, 4);

  assert.equal(again.due - T0, 1 * MIN, 'again -> 1 minute');
  assert.equal(hard.due - T0, 10 * MIN, 'hard -> 10 minutes');
  assert.equal(good.due - T0, 1 * DAY_MS, 'good -> 1 day');
  assert.equal(easy.due - T0, 4 * DAY_MS, 'easy -> 4 days');
  assert.equal(new Set([again.due, hard.due, good.due, easy.due]).size, 4, 'all four are different');

  assert.equal(again.learning, true);
  assert.equal(hard.learning, true);
  assert.equal(good.learning, false);
  assert.equal(easy.learning, false);
});

test('new card good graduates to 1 day and then climbs the normal SM-2 ladder (1 -> 6 -> 15)', () => {
  let card = grade(newCard('a'), 'good', T0);
  assert.equal(card.learning, false);
  assert.equal(card.reps, 1);
  assert.equal(card.interval, 1);
  assert.equal(card.due, T0 + DAY_MS);

  card = grade(card, 'good', card.due);
  assert.equal(card.interval, 6);
  assert.equal(card.reps, 2);

  card = grade(card, 'good', card.due);
  assert.equal(card.interval, 15);
  assert.equal(card.reps, 3);
});

test('new card hard stays in learning (10 min) and only graduates on good/easy', () => {
  const hard = grade(newCard('a'), 'hard', T0);
  assert.equal(hard.learning, true);
  assert.equal(hard.due, T0 + 10 * MIN);
  assert.equal(hard.reps, 0);

  // Another failed answer keeps it in learning.
  const hardAgain = grade(hard, 'again', T0 + 10 * MIN);
  assert.equal(hardAgain.learning, true);
  assert.equal(hardAgain.due, T0 + 10 * MIN + MIN);

  const passed = grade(hardAgain, 'good', T0 + 11 * MIN);
  assert.equal(passed.learning, false);
  assert.equal(passed.reps, 1);
  assert.equal(passed.interval, 1, 'back on the 1-day ladder');
  assert.equal(passed.due, T0 + 11 * MIN + DAY_MS);
});

test('failed review cards come back in minutes, keep relearning until answered right, then resume SRS', () => {
  // Mature card: 3 good reviews -> 15 days.
  let card = newCard('m');
  for (let i = 0; i < 3; i += 1) card = grade(card, 'good', card.due);
  assert.equal(card.interval, 15);
  assert.equal(card.learning, false);

  const lapsed = grade(card, 'again', card.due);
  assert.equal(lapsed.learning, true);
  assert.equal(lapsed.due, card.due + MIN, 'again returns in 1 minute the same session');
  assert.equal(lapsed.lapses, card.lapses + 1, 'again counts a lapse');
  assert.equal(lapsed.reps, 0);

  const hardship = grade(card, 'hard', card.due);
  assert.equal(hardship.learning, true);
  assert.equal(hardship.due, card.due + 10 * MIN, 'hard returns in 10 minutes the same session');
  assert.equal(hardship.lapses, card.lapses, 'hard is not a lapse');

  const graduated = grade(lapsed, 'good', lapsed.due);
  assert.equal(graduated.learning, false);
  assert.equal(graduated.interval, 1, 'normal ladder restarts at 1 day');
  assert.equal(grade(graduated, 'good', graduated.due).interval, 6, 'then 6 days');
});

// ----------------------------------------------------------- session queue

test('relearnGap is always between 5 and 10 cards and stable per card id', () => {
  for (let i = 0; i < 200; i += 1) {
    const gap = relearnGap(`card-${i}`);
    assert.ok(gap >= RELEARN_MIN && gap <= RELEARN_MAX, `gap ${gap} inside 5..10`);
    assert.equal(relearnGap(`card-${i}`), gap, 'stable for the same id');
  }
});

test('applyAnswer requeues again/hard 5-10 cards later and removes on good/easy', () => {
  const cards = Array.from({ length: 20 }, (_, i) => newCard(`c${String(i).padStart(2, '0')}`));
  let queue = [...cards];
  const first = queue[0];

  const failed = applyAnswer(queue, 'again', T0);
  assert.equal(failed.requeued, true);
  assert.equal(failed.queue.length, 20, 'card is still in the session');
  const position = failed.queue.findIndex((c) => c.id === first.id);
  assert.equal(position, relearnGap(first.id), 'reappears after exactly gap other cards');
  assert.ok(position >= 5 && position <= 9, 'index of a 5..10 gap');
  assert.equal(failed.queue[position].learning, true);
  assert.equal(failed.queue[position].due, T0 + MIN);
  assert.deepEqual(queue, cards, 'input queue is not mutated');

  // The requeued card, answered hard, is requeued again.
  let q2 = failed.queue;
  let steps = 0;
  while (q2[0].id !== first.id && steps < 50) {
    q2 = applyAnswer(q2, 'good', T0).queue;
    steps += 1;
  }
  assert.equal(q2[0].id, first.id, 'failed card reaches the front again');
  const hard = applyAnswer(q2, 'hard', T0);
  assert.equal(hard.requeued, true);
  assert.equal(hard.queue.findIndex((c) => c.id === first.id), relearnGap(first.id));

  // Answered good, it leaves the queue for real.
  let q3 = hard.queue;
  let more = 0;
  while (q3[0].id !== first.id && more < 50) {
    q3 = applyAnswer(q3, 'good', T0).queue;
    more += 1;
  }
  assert.equal(q3[0].id, first.id);
  const passed = applyAnswer(q3, 'good', T0);
  assert.equal(passed.requeued, false);
  assert.ok(!passed.queue.some((c) => c.id === first.id), 'good removes it from the session');
});

test('a failed card only leaves the session when answered good or easy', () => {
  const cards = [newCard('a'), newCard('b'), newCard('c')];
  let queue = [...cards];
  let result = applyAnswer(queue, 'again', T0);
  assert.ok(result.queue.some((c) => c.id === 'a'), 'again keeps the card in the session');
  queue = result.queue;
  // Walk to the failed card again and answer good.
  let guard = 0;
  while (queue[0].id !== 'a' && guard < 10) {
    queue = applyAnswer(queue, 'good', T0).queue;
    guard += 1;
  }
  assert.equal(queue[0].id, 'a');
  result = applyAnswer(queue, 'good', T0);
  assert.equal(result.requeued, false);
  assert.ok(!result.queue.some((c) => c.id === 'a'), 'good removes it from the session');
  assert.equal(result.card.learning, false);
  assert.equal(result.card.interval, 1);
});

test('buildQueue puts due review cards first and caps new cards to the daily allowance', () => {
  const review = { ...newCard('r1'), learning: false, reps: 2, interval: 6, due: T0 - MIN, firstReviewedAt: T0 - 10 * DAY_MS, lastReviewed: T0 - 9 * DAY_MS, reviews: 2 };
  const review2 = { ...newCard('r2'), learning: false, reps: 2, interval: 6, due: T0 - 2 * MIN, firstReviewedAt: T0 - 10 * DAY_MS, lastReviewed: T0 - 9 * DAY_MS, reviews: 2 };
  const fresh = Array.from({ length: 20 }, (_, i) => newCard(`n${String(i).padStart(2, '0')}`));

  const built = buildQueue({ cards: [...fresh, review, review2], now: T0, newLimit: 15, newToday: 0 });
  assert.equal(built.queue.length, 17, '2 review cards + 15 new');
  assert.deepEqual(built.queue.slice(0, 2).map((c) => c.id), ['r2', 'r1'], 'review cards first, soonest due first');
  assert.equal(built.queue.slice(2).length, 15);
  assert.equal(new Set(built.queue.slice(2).map((c) => c.id)).size, 15);
  assert.equal(built.skippedNew, 5, 'the other 5 stay waiting for another day');
  assert.equal(built.allowance, 15);
  assert.equal(DEFAULT_NEW_PER_DAY, 20);

  // Already introduced 10 today -> only 5 more new cards this session.
  const later = buildQueue({ cards: [...fresh, review], now: T0, newLimit: 15, newToday: 10 });
  assert.equal(later.queue.length, 1 + 5);
  assert.equal(later.skippedNew, 15);
  assert.equal(later.allowance, 5);

  // Cap reached -> no new cards at all, review cards still show.
  const full = buildQueue({ cards: [...fresh, review], now: T0, newLimit: 15, newToday: 15 });
  assert.deepEqual(full.queue.map((c) => c.id), ['r1']);
  assert.equal(full.skippedNew, 20);
});

test('daily cap with an injected clock: a big "add all" trickles in day by day', async () => {
  const store = createStorage(memoryDriver());
  const deck = createDeck(store);
  // 40 words dumped at once (like "add all" from a theme or a lesson).
  const entries = Array.from({ length: 40 }, (_, i) => ({ id: `w${i}`, hanzi: `字${i}`, pinyin: 'zì', english: [`w${i}`] }));
  await deck.addMany(entries, { now: T0 });

  // Day 1: limit 15.
  const day1 = buildQueue({ cards: await deck.getDueCards(T0), now: T0, newLimit: 15, newToday: 0 });
  assert.equal(day1.queue.length, 15, 'session 1 shows only 15 new cards');
  assert.equal(day1.skippedNew, 25);

  // Answer all 15 with "good" (clock injected: same instant for the session).
  for (let i = 0; i < 15; i += 1) {
    const card = day1.queue[i];
    await deck.answer(card.id, 'good', T0 + i * MIN);
  }
  const allAfterDay1 = await deck.listCards();
  assert.equal(countNewToday(allAfterDay1, T0 + 30 * MIN), 15, '15 introduced today');

  // Same day again: cap used up, nothing new to show.
  const sameDay = buildQueue({ cards: await deck.getDueCards(T0 + 30 * MIN), now: T0 + 30 * MIN, newLimit: 15, newToday: countNewToday(allAfterDay1, T0 + 30 * MIN) });
  assert.equal(sameDay.queue.filter((c) => isNewCard(c)).length, 0);
  assert.equal(sameDay.skippedNew, 25);

  // Next local day: the 15 from yesterday are due again? no (interval 1 day at
  // their answer time); the remaining 25 new cards become available, 15 of them.
  const tomorrow = T0 + 1 * DAY_MS + 2 * MIN;
  const tomorrowCards = await deck.getDueCards(tomorrow);
  const day2 = buildQueue({ cards: tomorrowCards, now: tomorrow, newLimit: 15, newToday: countNewToday(await deck.listCards(), tomorrow) });
  const freshDay2 = day2.queue.filter((c) => isNewCard(c));
  assert.equal(freshDay2.length, 15, 'next day another 15 enter');
  assert.equal(day2.skippedNew, 10);
});

test('countNewToday counts only cards first answered on that local calendar day', () => {
  const answered = (id, first) => ({ ...newCard(id), firstReviewedAt: first, lastReviewed: first, reviews: 1 });
  const cards = [
    answered('today-a', T0),
    answered('today-b', T0 + 2 * MIN),
    answered('yesterday', T0 - 1 * DAY_MS),
    answered('tomorrow', T0 + 1 * DAY_MS),
    newCard('never'),
  ];
  assert.equal(countNewToday(cards, T0), 2);
  assert.equal(countNewToday(cards, T0 + 1 * DAY_MS), 1);
  assert.equal(countNewToday(cards, T0 - 1 * DAY_MS), 1);
});

test('a whole session with a failed card: it returns 5-10 cards later and finishes when passed', () => {
  const cards = Array.from({ length: 12 }, (_, i) => newCard(`c${String(i).padStart(2, '0')}`));
  let queue = buildQueue({ cards, now: T0, newLimit: 15, newToday: 0 }).queue;
  const failedId = queue[0].id;
  const gap = relearnGap(failedId);

  let result = applyAnswer(queue, 'again', T0);
  assert.equal(result.wasNew, true);
  assert.equal(result.introducedNew, 1, 'counts against today\'s new-card cap');
  assert.equal(result.card.firstReviewedAt, T0);
  queue = result.queue;
  const at = queue.findIndex((c) => c.id === failedId);
  assert.equal(at, gap, 'comes back after 5-10 cards');
  assert.ok(at >= 5 && at <= 10);

  const seen = [];
  let answers = 1; // the "again" answer above
  let guard = 0;
  while (queue.length && guard < 100) {
    seen.push(queue[0].id);
    const rating = queue[0].id === failedId ? 'good' : 'good';
    queue = applyAnswer(queue, rating, T0).queue;
    answers += 1;
    guard += 1;
  }
  assert.equal(queue.length, 0, 'session ends');
  assert.ok(seen.includes(failedId), 'the failed card was shown again');
  assert.equal(answers, 13, '12 new cards answered once + 1 repeat of the failed card');
  assert.equal(seen.length, 12, 'the repeat is one of the cards still pending after the first answer');
});

// --------------------------------------------------------------- migration

test('old deck (cards saved before learning/firstReviewedAt) keeps working unchanged', async () => {
  const store = createStorage(memoryDriver());
  // Old-format records: exactly what the previous version persisted.
  const legacyNew = {
    id: 'dold1', hanzi: '旧', simp: '旧', trad: '旧', pinyin: 'jiù', pinyinNumeric: '', english: ['old'], defs: ['old'],
    source: 'lesson', sourceDetail: null, addedAt: T0 - 5 * DAY_MS, reviews: 0,
    ease: 2.5, reps: 0, lapses: 0, interval: 0, due: T0 - 5 * DAY_MS, lastReviewed: null, lastRating: null,
  };
  const legacyMature = {
    id: 'dold2', hanzi: '熟', simp: '熟', trad: '熟', pinyin: 'shú', pinyinNumeric: '', english: ['mature'], defs: ['mature'],
    source: 'dict', sourceDetail: null, addedAt: T0 - 30 * DAY_MS, reviews: 4,
    ease: 2.5, reps: 3, lapses: 0, interval: 15, due: T0 - 2 * DAY_MS, lastReviewed: T0 - 17 * DAY_MS, lastRating: 'good',
  };
  const legacyFailed = {
    id: 'dold3', hanzi: '难', simp: '难', trad: '难', pinyin: 'nán', pinyinNumeric: '', english: ['hard'], defs: ['hard'],
    source: 'lesson', sourceDetail: null, addedAt: T0 - 10 * DAY_MS, reviews: 2,
    ease: 1.8, reps: 0, lapses: 1, interval: 1, due: T0 - 1 * DAY_MS, lastReviewed: T0 - 2 * DAY_MS, lastRating: 'again',
  };
  for (const card of [legacyNew, legacyMature, legacyFailed]) await store.set('srs', card.id, card);

  const deck = createDeck(store);
  // No crash reading the old records; all three are due.
  const due = await deck.getDueCards(T0);
  assert.deepEqual(due.map((c) => c.id).sort(), ['dold1', 'dold2', 'dold3']);

  // Legacy new card still counts as new (subject to the cap), legacy answered
  // cards are review cards and do not consume today's new allowance.
  assert.equal(isNewCard(legacyNew), true);
  assert.equal(isNewCard(legacyMature), false);
  assert.equal(isNewCard(legacyFailed), false);
  assert.equal(isLearningCard(legacyNew), true);
  assert.equal(isLearningCard(legacyMature), false);
  assert.equal(isLearningCard(legacyFailed), false);
  assert.equal(countNewToday([legacyNew, legacyMature, legacyFailed], T0), 0);

  const built = buildQueue({ cards: due, now: T0, newLimit: 15, newToday: 0 });
  assert.deepEqual(built.queue.map((c) => c.id), ['dold2', 'dold3', 'dold1'], 'review cards first (soonest due), legacy new last');

  // Answering the legacy new card stamps firstReviewedAt and uses the new steps.
  const answeredNew = await deck.answer('dold1', 'good', T0);
  assert.equal(answeredNew.firstReviewedAt, T0);
  assert.equal(answeredNew.interval, 1);
  assert.equal(answeredNew.learning, false);
  assert.equal(answeredNew.due, T0 + DAY_MS);

  // Legacy mature card answered again -> same-session relearning, not "1 day".
  const lapsed = await deck.answer('dold2', 'again', T0);
  assert.equal(lapsed.learning, true);
  assert.equal(lapsed.due, T0 + MIN);
  assert.equal(lapsed.lapses, 1);

  // The stored old failed card keeps its stored schedule until answered.
  assert.equal((await deck.getCard('dold3')).due, T0 - DAY_MS);
  const passed = await deck.answer('dold3', 'good', T0);
  assert.equal(passed.learning, false);
  assert.equal(passed.interval, 1);
  assert.equal(passed.due, T0 + DAY_MS);
});

// ------------------------------------------------------ lesson completion

test('addLessonToReview adds the lesson words once (idempotent) and reports the new count', async () => {
  const store = createStorage(memoryDriver());
  const deck = createDeck(store);
  const lesson = {
    id: 'hsk1-01',
    vocabulary: [
      { hanzi: '你', pinyin: 'nǐ', english: 'you' },
      { hanzi: '好', pinyin: 'hǎo', english: 'good' },
      { hanzi: '我', pinyin: 'wǒ', english: 'I' },
    ],
  };
  const added = await addLessonToReview(lesson, { add: deck.addToReview, now: T0 });
  assert.equal(added, 3, 'three new words added');

  const again = await addLessonToReview(lesson, { add: deck.addToReview, now: T0 });
  assert.equal(again, 0, 'idempotent: nothing new the second time');
  assert.equal((await deck.listCards()).length, 3);

  const cards = await deck.listCards();
  for (const card of cards) {
    assert.equal(card.source, 'lesson');
    assert.equal(card.sourceDetail, 'hsk1-01');
  }
});

test('addLessonToReview counts only words not already in the deck', async () => {
  const store = createStorage(memoryDriver());
  const deck = createDeck(store);
  await deck.addToReview({ hanzi: '你', pinyin: 'nǐ', english: 'you', source: 'dict' }, { now: T0 });
  const added = await addLessonToReview(
    { id: 'hsk1-01', vocabulary: [{ hanzi: '你', pinyin: 'nǐ', english: 'you' }, { hanzi: '好', pinyin: 'hǎo', english: 'good' }] },
    { add: deck.addToReview, now: T0 },
  );
  assert.equal(added, 1, 'only 好 is new');
  assert.equal((await deck.listCards()).length, 2);
});
