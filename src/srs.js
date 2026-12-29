/**
 * srs.js — spaced repetition (SM-2) for the review deck.
 *
 * CARD FORMAT (documented contract, stored in the `srs` store, key = id):
 *   {
 *     id:            string   stable id, from entry.id (CC-CEDICT) else `hanzi|pinyin`
 *     hanzi:         string   front of the card (Chinese, simplified)
 *     simp:          string   alias of hanzi (the review UI reads this)
 *     trad:          string   traditional form, defaults to hanzi
 *     pinyin:        string   accented reading
 *     pinyinNumeric: string   toneless/numeric reading, used for id + search
 *     english:       string[] meanings (the review UI reads this as `defs`)
 *     defs:          string[] alias of english
 *     source:        string   where the card came from: 'dict' | 'lesson' | 'reading' | ...
 *     sourceDetail:  string|null  optional finer origin (theme/lesson id); null when absent
 *     addedAt:       number   epoch ms when first added
 *     reviews:       number   how many times it was answered
 *     ease:          number   SM-2 ease factor, never below 1.3
 *     reps:          number   consecutive successful reviews
 *     lapses:        number   how many times it was failed (answered "again")
 *     interval:      number   days until the next review (fractional during learning steps)
 *     due:           number   epoch ms when it is due next
 *     learning:      boolean  true while in the learning/relearning steps (minutes);
 *                             false once the card is on the day-based SM-2 ladder
 *     firstReviewedAt: number|null  epoch ms of the first answer (used for the daily new-card cap)
 *     lastReviewed:  number|null
 *     lastRating:    string|null
 *     kind:          string|null  optional card kind; 'phrase' = a mined sentence
 *                             (hanzi is a full sentence, `meaningEs` its translation).
 *                             Cards saved before this field existed have no kind and
 *                             are word cards — they keep working untouched.
 *     unknownWord:   string|null  optional i+1 word inside a phrase card
 *   }
 *
 * Scheduling (learning steps + review ladder):
 *   - a brand-new card (never answered) shows four different real intervals:
 *     again = 1 min, hard = 10 min (both stay in learning), good = 1 day,
 *     easy = 4 days (both graduate to the SM-2 ladder).
 *   - "again"/"hard" on any card send it back to learning due in 1/10 minutes,
 *     so the session can show it again after a few cards; it only leaves
 *     learning when answered "good" or "easy", and then follows the normal
 *     ladder (1 day -> 6 days -> previous * ease...).
 *   - cards saved before `learning`/`firstReviewedAt` existed keep working:
 *     a legacy never-answered card is treated as new, anything already
 *     answered keeps its stored schedule (safe read-only migration).
 *
 * addToReview() also accepts `{ id?, hanzi|simp, pinyin, english|defs, source, sourceDetail, ... }`
 * with `hanzi`/`english` as the canonical names — every entry shape works.
 *
 * Two layers, so the algorithm is testable on its own:
 *  - pure: `grade(card, rating, now)` -> next card, `nextDue(card, rating, now)`.
 *  - async deck API: `addToReview`, `getDueCards` (optional source/sourceDetail
 *    filter), `answer`, `countDue`, `countDueBySource`. Persistence goes through src/storage.js ONLY (store 'srs'), never
 *    IndexedDB/localStorage directly. `createDeck(store)` binds the API to any
 *    storage instance — tests pass an in-memory one.
 */
import storage from './storage.js';
import { prettyPinyin } from './pinyin.js';
import { localDayNumber } from './day.js';

export const DAY_MS = 86_400_000;
/** Sentence cards a reader may mine per local calendar day. */
export const MAX_NEW_PHRASES_PER_DAY = 10;
export const PHRASE_KIND = 'phrase';
export const RATINGS = ['again', 'hard', 'good', 'easy'];
export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
/** Rating below this quality is a lapse: the card restarts its interval ladder. */
export const FAIL_BELOW = 3;

/** SM-2 "quality" per rating. */
const QUALITY = { again: 0, hard: 3, good: 4, easy: 5 };
/** Extra interval malus/bonus applied once the card is in the review phase. */
const INTERVAL_MODIFIER = { hard: 0.8, good: 1, easy: 1.3 };
/** Learning steps, in minutes: a failed card comes back in the same session. */
export const LEARN_STEPS = { again: 1, hard: 10 };
/** First interval (days) when a learning card graduates on good/easy. */
export const GRADUATE_DAYS = { good: 1, easy: 4 };
const MINUTE_MS = 60_000;

const asArray = (value) =>
  Array.isArray(value) ? value.filter(Boolean) : value === undefined || value === null || value === '' ? [] : [value];

const clampEase = (ease) => Math.max(MIN_EASE, ease);

/** Stable card id: the dataset id when present, else the word + reading. */
export function cardId(entry) {
  if (entry?.id !== undefined && entry?.id !== null && entry.id !== '') return `d${entry.id}`;
  return `x${entry?.hanzi ?? entry?.simp ?? ''}|${entry?.pinyinNumeric ?? entry?.pinyin ?? ''}`;
}

/**
 * True for a card that has never been answered. Legacy records (saved before
 * `firstReviewedAt` existed) are recognised by having no `lastReviewed` and no
 * reviews, so old new-cards keep counting as new.
 */
export function isNewCard(card) {
  if (!card) return false;
  return card.firstReviewedAt == null && card.lastReviewed == null && (card.reviews ?? 0) === 0;
}

/**
 * True while a card is in the learning / relearning steps (due in minutes).
 * Legacy records without the `learning` field: only never-answered cards count
 * as learning; anything already answered keeps its stored schedule untouched.
 */
export function isLearningCard(card) {
  if (!card) return false;
  if (typeof card.learning === 'boolean') return card.learning;
  return card.lastReviewed == null && (card.reps ?? 0) === 0;
}

/** Scheduling state for a card first seen at `now`, before any answer. */
export function newCardState(now = Date.now()) {
  return {
    ease: DEFAULT_EASE,
    reps: 0,
    lapses: 0,
    interval: 0,
    due: now,
    learning: true,
    lastReviewed: null,
    lastRating: null,
  };
}

/**
 * Pure scheduling step: card in, `{...card, ...nextState}` out. No I/O.
 *
 *  - again (quality 0): a failure. Due in 1 minute (learning step); a card
 *    already out of learning counts a lapse and resets reps.
 *  - hard (quality 3): due in 10 minutes (learning step). Ease drops and the
 *    card must be answered good/easy before it returns to the ladder.
 *  - good (quality 4) / easy (quality 5): graduate from learning with 1 day /
 *    4 days, else climb the SM-2 ladder 1 -> 6 -> round(previous * ease * modifier).
 *  - ease follows the SM-2 update and never drops below MIN_EASE (1.3).
 *
 * Ratings are restricted to RATINGS; anything else throws.
 */
export function grade(card, rating, now = Date.now()) {
  if (!RATINGS.includes(rating)) {
    throw new RangeError(`srs: unknown rating "${rating}" (expected ${RATINGS.join('/')})`);
  }
  const base = card ?? {};
  const quality = QUALITY[rating];
  const ease = clampEase((base.ease ?? DEFAULT_EASE) + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
  let reps = base.reps ?? 0;
  let lapses = base.lapses ?? 0;
  const wasNew = isNewCard(base);
  const wasLearning = isLearningCard(base);
  let interval;
  let due;
  let learning;

  if (rating === 'again' || rating === 'hard') {
    // Failed: back to the learning steps, due in minutes so the session can
    // show the card again after a few others.
    learning = true;
    const minutes = LEARN_STEPS[rating];
    interval = minutes / 1440;
    due = now + minutes * MINUTE_MS;
    if (rating === 'again') {
      reps = 0;
      if (!wasNew) lapses += 1;
    }
  } else {
    learning = false;
    if (wasLearning) {
      reps = 1;
      interval = GRADUATE_DAYS[rating];
    } else {
      reps += 1;
      if (reps === 1) interval = 1;
      else if (reps === 2) interval = 6;
      else interval = Math.max(1, Math.round((base.interval ?? 0) * (base.ease ?? DEFAULT_EASE) * INTERVAL_MODIFIER[rating]));
    }
    due = now + interval * DAY_MS;
  }

  return { ...base, ease, reps, lapses, interval, due, learning, lastReviewed: now, lastRating: rating };
}

/** When the card would be due next if answered `rating` at `now`. */
export function nextDue(card, rating, now = Date.now()) {
  return grade(card, rating, now).due;
}

/** Card record built from a dictionary/lesson entry (accepts both field namings). */
export function makeCard(entry = {}, now = Date.now()) {
  const hanzi = entry.hanzi ?? entry.simp ?? '';
  const english = asArray(entry.english ?? entry.defs ?? entry.meaning);
  return {
    id: cardId(entry),
    hanzi,
    simp: hanzi,
    trad: entry.trad ?? hanzi,
    pinyin: entry.pinyin ?? '',
    pinyinNumeric: entry.pinyinNumeric ?? '',
    english,
    defs: english,
    /** Spanish translation of `defs`, when the entry had one (review in es). */
    meaningEs: asArray(entry.meaningEs ?? entry.defsEs ?? []),
    source: entry.source ?? 'dict',
    sourceDetail: entry.sourceDetail ?? null,
    kind: entry.kind ?? null,
    unknownWord: entry.unknownWord ?? null,
    addedAt: now,
    firstReviewedAt: null,
    reviews: 0,
    ...newCardState(now),
  };
}

/** True for a mined sentence card (`kind: 'phrase'`). Legacy cards are words. */
export function isPhraseCard(card) {
  return card?.kind === PHRASE_KIND;
}

/** Phrase cards mined during the local calendar day of `now` (the daily cap). */
export function countPhrasesToday(cards, now = Date.now()) {
  const today = localDayNumber(now);
  let count = 0;
  for (const card of cards ?? []) {
    if (!isPhraseCard(card) || card.addedAt == null) continue;
    if (localDayNumber(card.addedAt) === today) count += 1;
  }
  return count;
}

/**
 * Reading of a card or entry as written: tones are kept (`好 hào` and `好 hǎo`
 * are different readings), everything else that only changes how the same
 * reading is spelled (case, spaces, apostrophes, hyphens, the syllable dot,
 * `v` for `ü`) is normalised away. HSK lists write `爸爸 bàba`/`北京 Běijīng`
 * and CEDICT writes `bà ba`/`Běi jīng`: both are the same reading here.
 */
export const readingKey = (pinyin) =>
  prettyPinyin(String(pinyin ?? ''))
    .normalize('NFC')
    .toLowerCase()
    .replace(/u:/g, 'ü')
    .replace(/v/g, 'ü')
    .replace(/[\s'’`·.-]+/g, '');

/**
 * The ONE identity rule for the deck: same hanzi AND same reading. It is used
 * by `addToReview`, `addMany`, the TSV preview and the TSV import, so a word is
 * "already there" or not by the same rule everywhere. An entry without a
 * reading (or a card stored without one) matches any reading of the same hanzi.
 */
export function createIdentity(cards = []) {
  const byExact = new Map(); // `${hanzi}\0${reading}` -> card
  const byHanzi = new Map(); // hanzi -> first card with that hanzi
  const byHanziNoReading = new Map(); // hanzi -> card stored without a reading
  const hanziOf = (item) => item?.hanzi ?? item?.simp ?? '';
  const readingOf = (item) => readingKey(item?.pinyin || item?.pinyinNumeric);
  const add = (card) => {
    const hanzi = hanziOf(card);
    if (!hanzi) return;
    if (!byHanzi.has(hanzi)) byHanzi.set(hanzi, card);
    const reading = readingOf(card);
    if (reading) byExact.set(`${hanzi}\u0000${reading}`, card);
    else byHanziNoReading.set(hanzi, card);
  };
  for (const card of cards) add(card);
  return {
    add,
    /** The stored card this entry duplicates, or null. */
    find(entry) {
      const hanzi = hanziOf(entry);
      if (!hanzi) return null;
      const reading = readingOf(entry);
      if (!reading) return byHanzi.get(hanzi) ?? null;
      return byExact.get(`${hanzi}\u0000${reading}`) ?? byHanziNoReading.get(hanzi) ?? null;
    },
    has(entry) {
      return this.find(entry) !== null;
    },
  };
}

/**
 * Deck API bound to a storage instance (defaults to the app's shared storage).
 * `createDeck(store)` is how tests get an isolated in-memory deck.
 */
export function createDeck(store = storage) {
  const getCard = (id) => store.get('srs', id);

  const listCards = async () => (await store.list('srs')).map((row) => row.value).filter(Boolean);

  /**
   * Cards due at or before `now`, soonest first (ties broken by id, stable).
   *
   * Accepts either a plain `now` (legacy call: `getDueCards(Date.now())`) or an
   * options object `{ now?, source?, sourceDetail? }`. When `source` (and/or
   * `sourceDetail`) is given, only matching cards are returned; a card with no
   * source counts as 'unknown'. Omitting the filters keeps the old behavior.
   */
  const getDueCards = async (nowOrOptions = Date.now()) => {
    const opts = typeof nowOrOptions === 'object' && nowOrOptions !== null ? nowOrOptions : { now: nowOrOptions };
    const now = opts.now ?? Date.now();
    return (await listCards())
      .filter((card) => (card.due ?? 0) <= now)
      .filter((card) => opts.source === undefined || (card.source || 'unknown') === opts.source)
      .filter((card) => opts.sourceDetail === undefined || card.sourceDetail === opts.sourceDetail)
      .sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || String(a.id).localeCompare(String(b.id)));
  };

  const countDue = async (now = Date.now()) => (await getDueCards(now)).length;

  /** Due cards grouped by source: `{ [source]: n }`; cards without one -> 'unknown'. */
  const countDueBySource = async (now = Date.now()) => {
    const counts = {};
    for (const card of await getDueCards(now)) {
      const key = card.source || 'unknown';
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };

  /**
   * Adds an entry to the deck. Idempotent by id AND by content with the deck's
   * one identity rule (`createIdentity`): the same word (same hanzi + reading)
   * never enters twice, whatever id a screen passed.
   */
  const addToReview = async (entry = {}, { now = Date.now() } = {}) => {
    const id = cardId(entry);
    const existing = await store.get('srs', id);
    if (existing) return { card: existing, created: false };
    const same = createIdentity(await listCards()).find(entry);
    if (same) return { card: same, created: false };
    const card = makeCard(entry, now);
    await store.set('srs', id, card);
    return { card, created: true };
  };

  /**
   * Adds many entries in one pass: one `listCards()` for the whole batch instead
   * of one per entry, so importing N cards stays linear (docs/REVIEW-2.md I12).
   * Same identity rule as `addToReview` (`createIdentity`), so a write can never
   * overwrite a card that is already there.
   * Returns `{ results, createdCards }`: one `{card, created}` per entry, and the
   * cards this call actually inserted (so a caller can post-process them).
   */
  const addMany = async (entries = [], { now = Date.now() } = {}) => {
    const existing = await listCards();
    const byId = new Map(existing.map((card) => [card.id, card]));
    const identity = createIdentity(existing);
    const results = [];
    const createdCards = [];
    for (const entry of entries) {
      const id = cardId(entry);
      const card = byId.get(id) ?? identity.find(entry);
      if (card) {
        results.push({ card, created: false });
        continue;
      }
      const fresh = makeCard(entry, now);
      await store.set('srs', fresh.id, fresh);
      byId.set(fresh.id, fresh);
      identity.add(fresh);
      results.push({ card: fresh, created: true });
      createdCards.push(fresh);
    }
    return { results, createdCards };
  };

  /**
   * Adds a mined sentence card (kind 'phrase'). The daily cap is 10 per local
   * calendar day: once that many phrases were added today, returns
   * `{ card: null, created: false, limited: true }` and writes nothing. Same
   * dedupe rules as addToReview (saving the same sentence twice is a no-op).
   * `maxPerDay: 0` disables mining.
   */
  const addPhrase = async (entry = {}, { now = Date.now(), maxPerDay = MAX_NEW_PHRASES_PER_DAY } = {}) => {
    const limit = Math.max(0, Math.floor(Number(maxPerDay) || 0));
    const used = countPhrasesToday(await listCards(), now);
    if (used >= limit) return { card: null, created: false, limited: true, used, limit };
    const result = await addToReview({ ...entry, kind: PHRASE_KIND }, { now });
    return { ...result, limited: false, used: used + (result.created ? 1 : 0), limit };
  };

  /** Applies a rating to a stored card, persists and returns the new card. */
  const answer = async (id, rating, now = Date.now()) => {
    const card = await store.get('srs', id);
    if (!card) throw new Error(`srs: unknown card "${id}"`);
    const next = { ...grade(card, rating, now), reviews: (card.reviews ?? 0) + 1 };
    // First answer of a never-seen card: remember when, for the daily new cap.
    if (isNewCard(card)) next.firstReviewedAt = now;
    await store.set('srs', id, next);
    return next;
  };

  const removeCard = (id) => store.remove('srs', id);

  const deckStats = async (now = Date.now()) => {
    const cards = await listCards();
    return { total: cards.length, due: cards.filter((card) => (card.due ?? 0) <= now).length };
  };

  return { addToReview, addMany, addPhrase, getDueCards, answer, gradeCard: answer, countDue, countDueBySource, getCard, listCards, removeCard, deckStats };
}

const deck = createDeck();

/**
 * Applies a rating and announces it on `chino:review_done`. Shared by the review
 * and hard-words screens so both advance/notify identically. Throws (and does
 * not notify) if the card cannot be saved, so callers can avoid advancing.
 */
export async function answerAndNotify(id, rating, remaining, now = Date.now()) {
  const updated = await deck.answer(id, rating, now);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('chino:review_done', {
        detail: { id: updated.id, rating, interval: updated.interval, due: updated.due, reviews: updated.reviews, remaining },
      }),
    );
  }
  return updated;
}

export const addToReview = deck.addToReview;
export const addMany = deck.addMany;
export const addPhrase = deck.addPhrase;
export const getDueCards = deck.getDueCards;
export const answer = deck.answer;
export const countDue = deck.countDue;
export const countDueBySource = deck.countDueBySource;
export const getCard = deck.getCard;
export const listCards = deck.listCards;
export const removeCard = deck.removeCard;
export const deckStats = deck.deckStats;

/* Aliases so the screens that were written against the earlier names keep working. */
export const dueCards = deck.getDueCards;
export const gradeCard = deck.answer;
/** Kept for the pure-step name used before `grade` landed. */
export const schedule = grade;
