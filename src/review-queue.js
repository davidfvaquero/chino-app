/**
 * review-queue.js — pure session queue for the review screen.
 *
 * No DOM, no storage: every function takes plain card objects and an injected
 * clock (`now`, epoch ms), so the whole review session is testable in Node.
 *
 * Two rules live here:
 *
 *  1. Daily cap of NEW cards. `buildQueue` receives the due cards, the limit
 *     (`newLimit`, settings.newPerDay, default 20) and how many new cards were
 *     already introduced today (`countNewToday`, by local calendar day). It
 *     keeps at most `newLimit - newToday` never-answered cards; the rest stay
 *     due in the deck and enter on the following days. A "add all" that dumps
 *     40 words into the deck therefore only yields the daily allowance.
 *     Review cards always go first, soonest due first.
 *
 *  2. Same-session relearning. `applyAnswer` pops the front card, grades it
 *     with srs.grade() and, when the answer was "again" or "hard", puts the
 *     updated card back `relearnGap(id)` positions ahead (5-10 cards, stable
 *     per card id). The card only leaves the queue when answered "good" or
 *     "easy"; after graduating it follows the normal SM-2 ladder again.
 */
import { grade, isNewCard, RATINGS } from './srs.js';
import { localDayNumber } from './day.js';

export const DEFAULT_NEW_PER_DAY = 20;
export const RELEARN_MIN = 5;
export const RELEARN_MAX = 10;

/** New cards first answered during the local calendar day of `now`. */
export function countNewToday(cards, now = Date.now()) {
  const today = localDayNumber(now);
  let count = 0;
  for (const card of cards ?? []) {
    if (!card || isNewCard(card)) continue;
    // Only the explicit first-answer stamp counts: legacy cards answered
    // before this field existed are already in the deck and never consume
    // the daily allowance of new cards.
    const first = card.firstReviewedAt;
    if (first != null && localDayNumber(first) === today) count += 1;
  }
  return count;
}

/** How many cards later a failed card comes back: 5..10, stable for an id. */
export function relearnGap(id) {
  const text = String(id ?? '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return RELEARN_MIN + (hash % (RELEARN_MAX - RELEARN_MIN + 1));
}

const byDueThenId = (a, b) =>
  (a.due ?? 0) - (b.due ?? 0)
  || (Number(a.ankiOrder ?? 0) - Number(b.ankiOrder ?? 0))
  || String(a.id ?? '').localeCompare(String(b.id ?? ''));

/**
 * Builds the session queue from the cards due at `now`.
 *
 * @param {{cards?: object[], now?: number, newLimit?: number, newToday?: number}} options
 * @returns {{queue: object[], skippedNew: number, allowance: number}}
 */
export function buildQueue({ cards = [], now = Date.now(), newLimit = DEFAULT_NEW_PER_DAY, newToday = 0 } = {}) {
  const due = (cards ?? []).filter((card) => (card.due ?? 0) <= now);
  const reviews = due.filter((card) => !isNewCard(card)).sort(byDueThenId);
  const fresh = due.filter(isNewCard).sort(byDueThenId);
  const limit = Math.max(0, Math.floor(Number(newLimit) || 0));
  const used = Math.max(0, Math.floor(Number(newToday) || 0));
  const allowance = Math.max(0, limit - used);
  const picked = fresh.slice(0, allowance);
  return { queue: [...reviews, ...picked], skippedNew: fresh.length - picked.length, allowance };
}

/**
 * Answers the front card of the queue. Pure: returns the new queue and the
 * updated card; never mutates the input array or the card.
 *
 * @returns {{queue: object[], card: object, requeued: boolean, wasNew: boolean, introducedNew: number}}
 */
export function applyAnswer(queue, rating, now = Date.now()) {
  if (!RATINGS.includes(rating)) {
    throw new RangeError(`review-queue: unknown rating "${rating}" (expected ${RATINGS.join('/')})`);
  }
  const [card, ...rest] = queue ?? [];
  if (!card) throw new Error('review-queue: empty queue');
  const wasNew = isNewCard(card);
  let updated = grade(card, rating, now);
  if (wasNew) updated = { ...updated, firstReviewedAt: now };
  const requeued = rating === 'again' || rating === 'hard';
  if (requeued) {
    const at = Math.min(rest.length, relearnGap(card.id));
    rest.splice(at, 0, updated);
  }
  return { queue: rest, card: updated, requeued, wasNew, introducedNew: wasNew ? 1 : 0 };
}
