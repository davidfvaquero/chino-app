/**
 * session-logic.js — pure logic of «Sesión de hoy» (`#/learn/session`).
 *
 * One chained session, the button at the top of Home:
 *
 *   1. review  — the due cards, with the daily cap of new cards (review-queue)
 *   2. new     — five new words of the current HSK level
 *   3. listen  — one short dialogue of that level, to listen to
 *   4. summary — minutes and streak, then back to Home
 *
 * This file owns the deterministic plan (same day -> same words and same
 * dialogue), the block state machine (done / skipped / pending) and the minute
 * estimate. `src/learn/session.js` only draws it and persists the state under
 * ('progress', `session:YYYY-MM-DD`): a session saved on another day is
 * ignored, so every day starts clean, and a session closed halfway resumes on
 * the first pending block.
 */

/** The blocks of the session, in order. The summary is not a block: it is the
 *  state after the last one. */
export const BLOCKS = ['review', 'new', 'listen'];
/** New words per session (the task asks for five). */
export const NEW_COUNT = 5;
/** Storage store for the session state (same one as the lessons progress). */
export const STORE = 'progress';

/** Key of a day's session: `session:2026-12-29`. */
export function sessionKey(dayKey) {
  return `session:${dayKey}`;
}

/**
 * Five new words, deterministic per day: a five-word window over the level
 * list that moves five entries every local day, wrapping around the list.
 */
export function pickNewWords(items, dayNumber, count = NEW_COUNT) {
  const list = (Array.isArray(items) ? items : []).filter(
    (item) => item && typeof item.hanzi === 'string' && item.hanzi,
  );
  const wanted = Math.max(1, Math.floor(Number(count) || 0));
  const out = [];
  const seen = new Set();
  if (!list.length) return out;
  const start = Math.abs(Math.floor(Number(dayNumber) || 0)) * wanted;
  for (let i = 0; i < list.length && out.length < wanted; i += 1) {
    const item = list[(start + i) % list.length];
    if (seen.has(item.hanzi)) continue;
    seen.add(item.hanzi);
    out.push(item);
  }
  return out;
}

/** One dialogue for the day: same index for the same local day, wrapping. */
export function pickListening(entries, dayNumber) {
  const list = (Array.isArray(entries) ? entries : []).filter((entry) => entry && entry.id);
  if (!list.length) return null;
  const day = Math.abs(Math.floor(Number(dayNumber) || 0));
  return list[day % list.length];
}

/** A fresh, unstarted session for `day`. */
export function emptySession(day) {
  return { day: String(day ?? ''), status: {}, startedAt: null, finishedAt: null };
}

/** A saved state, or a fresh one when it belongs to another day / is broken. */
export function normalizeSession(saved, day) {
  if (!saved || typeof saved !== 'object' || String(saved.day ?? '') !== String(day ?? '')) {
    return emptySession(day);
  }
  const status = {};
  for (const block of BLOCKS) {
    const value = saved.status?.[block];
    if (value === 'done' || value === 'skipped') status[block] = value;
  }
  return {
    day: String(day ?? ''),
    status,
    startedAt: Number.isFinite(saved.startedAt) ? saved.startedAt : null,
    finishedAt: Number.isFinite(saved.finishedAt) ? saved.finishedAt : null,
  };
}

/** First block still pending, or 'summary' when every block is settled. */
export function nextBlock(state) {
  return BLOCKS.find((block) => !state?.status?.[block]) ?? 'summary';
}

/** 1-based step for the header (the summary is step 4). */
export function stepNumber(state) {
  const index = BLOCKS.indexOf(nextBlock(state));
  return index < 0 ? BLOCKS.length + 1 : index + 1;
}

/**
 * Marks a block done/skipped (pure). The first mark starts the clock; settling
 * the last block finishes the session.
 */
export function markBlock(state, block, status = 'done', now = Date.now()) {
  if (!BLOCKS.includes(block)) return state;
  if (status !== 'done' && status !== 'skipped') return state;
  const next = {
    ...state,
    status: { ...(state?.status ?? {}), [block]: status },
    startedAt: Number.isFinite(state?.startedAt) ? state.startedAt : now,
    finishedAt: state?.finishedAt ?? null,
  };
  if (nextBlock(next) === 'summary') next.finishedAt = next.finishedAt ?? now;
  return next;
}

/** Skips a block, the "Skip" button of every block. */
export function skipBlock(state, block, now = Date.now()) {
  return markBlock(state, block, 'skipped', now);
}

/** {minutes, done, skipped}: what the summary shows. */
export function summary(state, now = Date.now()) {
  const done = BLOCKS.filter((block) => state?.status?.[block] === 'done');
  const skipped = BLOCKS.filter((block) => state?.status?.[block] === 'skipped');
  const minutes = Number.isFinite(state?.startedAt)
    ? Math.min(90, Math.max(1, Math.round((now - state.startedAt) / 60000)))
    : 0;
  return { minutes, done, skipped };
}

/**
 * Rough minutes of a session: ~30 s per due card (capped at 8), 8 min for the
 * five new words and 5 min for the dialogue. That keeps a normal session in
 * the 15-20 min the task asks for.
 */
export function estimateMinutes({ due = 0, newCount = NEW_COUNT, listen = true } = {}) {
  const cards = Math.max(0, Number(due) || 0);
  const review = cards > 0 ? Math.max(4, Math.min(8, Math.round(cards * 0.5))) : 0;
  const words = newCount > 0 ? 8 : 0;
  const audio = listen ? 5 : 0;
  return Math.min(20, Math.max(0, review + words + audio));
}
