/**
 * src/sync/merge.js — pure merge logic for cross-device sync. No I/O, no DOM.
 *
 * A "record" (a blob) is one value of one store key:
 *   { store, key, value, updated_at, deleted? }
 * `updated_at` is epoch ms (0 = "never stamped locally": loses to any stamped
 * record). `deleted` is a tombstone: the key was removed on that device.
 *
 * Rule per key, last-writer-wins with these refinements:
 *  - `gamification/state` is NOT a single value: it holds points, the day
 *    calendar and the achievements of the whole account. Two devices that
 *    study offline must ADD them, so this store has a semantic merger
 *    (`mergeGamification`) that unions the days and recomputes points/streak.
 *  - `progress` lists (placement history, hanzi alternates) are unions too:
 *    keeping only the last writer's list dropped lessons studied elsewhere.
 *  - srs cards (spaced repetition) keep the copy with the HIGHER `reviews`
 *    count, so a device with a skewed/future clock cannot wipe out real study
 *    work. Ties fall back to `updated_at`.
 *  - a deletion is just a write: the newest side wins, and on an exact tie the
 *    tombstone wins (never resurrect a key for free).
 *  - `preferLocal` marks a key this device changed and has not synced yet: the
 *    user's last action here wins over the remote copy (the server clock is
 *    not involved, so a clock that runs behind cannot lose a fresh edit).
 *
 * Ties on `updated_at` are broken by the serialised value (tombstones first),
 * NOT by argument order: merge(a, b) and merge(b, a) return the same winner, so
 * two devices that edit at the same millisecond still converge.
 */

/** Stores that are synced. `meta` is device-local on purpose and never leaves. */
export const SYNC_STORES = ['srs', 'progress', 'gamification', 'settings'];

const SEP = '\u0000';
/** Stable identity of a blob across devices. */
export const recordKey = (record) => `${record.store}${SEP}${record.key}`;

const ts = (record) => record?.updated_at ?? 0;
const isDeleted = (record) => Boolean(record?.deleted);
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

/**
 * JSON with object keys sorted: the one way to compare two values in sync. The
 * server stores `value` as Postgres `jsonb`, which does NOT keep key order, so a
 * plain `JSON.stringify` made two equal values look different — a pulled row was
 * re-uploaded on every sync and two devices could tie-break the same pair
 * differently (REVIEW-thermo-cuentas N1, ronda-3 M9). Lives here because the
 * merge is the owner of comparing values; client.js imports it.
 */
export const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

const reviewsOf = (record) => {
  const value = record?.value;
  return value && typeof value === 'object' ? Number(value.reviews ?? 0) || 0 : 0;
};
/** Stable, argument-order-independent tie-break for equal timestamps. */
const stableValue = (record) => {
  try {
    return canonical(record?.value ?? null);
  } catch {
    return String(record?.value);
  }
};

/** Per-day counters: the same day on two devices adds nothing twice, take max. */
function maxPerKey(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [key, value] of Object.entries(map ?? {})) {
      out[key] = Math.max(Number(out[key]) || 0, Number(value) || 0);
    }
  }
  return out;
}

/** Object of objects (levels -> { lessonId: true }): union of the inner keys. */
function unionNested(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [outer, inner] of Object.entries(map ?? {})) {
      out[outer] = { ...(out[outer] ?? {}), ...(inner ?? {}) };
    }
  }
  return out;
}

/** Achievements: unlocked once, so the EARLIEST unlock time is the truth. */
function unionAchievements(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [id, at] of Object.entries(map ?? {})) {
      if (out[id] == null || (at != null && at < out[id])) out[id] = at;
    }
  }
  return out;
}

/** Streak recomputed from the merged calendar (never trusted as a total). */
function streakFromDays(days, freezesUsed = []) {
  const frozen = new Set(freezesUsed.map((f) => f?.week));
  const numbers = Object.keys(days ?? {})
    .map(Number)
    .filter((day) => (days?.[day] ?? 0) > 0)
    .sort((a, b) => a - b);
  // Same Monday-based week number as src/day.js weekStartNumber (freezes store it).
  const weekOf = (day) => day - ((day + 3) % 7);
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of numbers) {
    if (previous != null && day === previous + 1) run += 1;
    else if (previous != null && day === previous + 2 && frozen.has(weekOf(previous + 1))) run += 1;
    else run = 1;
    best = Math.max(best, run);
    previous = day;
  }
  return { streak: run, bestStreak: best, lastDay: previous };
}

/** Union of the two gamification/state blobs (see the header). */
export function mergeGamification(local, remote) {
  const a = isObject(local) ? local : {};
  const b = isObject(remote) ? remote : {};
  const days = maxPerKey(a.days, b.days);
  const dayEvents = {};
  for (const day of new Set([...Object.keys(a.dayEvents ?? {}), ...Object.keys(b.dayEvents ?? {})])) {
    dayEvents[day] = maxPerKey(a.dayEvents?.[day], b.dayEvents?.[day]);
  }
  const dayPoints = maxPerKey(a.dayPoints, b.dayPoints);
  const events = maxPerKey(a.events, b.events);
  const levels = unionNested(a.levels, b.levels);
  const achievements = unionAchievements(a.achievements, b.achievements);
  // Freezes are free once per week: dedupe by day, keep both weeks.
  const freezes = new Map();
  for (const freeze of [...(a.freezesUsed ?? []), ...(b.freezesUsed ?? [])]) {
    if (freeze?.day) freezes.set(freeze.day, freeze);
  }
  const freezesUsed = [...freezes.values()].sort((x, y) => String(x.day).localeCompare(String(y.day)));
  const earned = Object.values(dayPoints).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const { streak, bestStreak, lastDay } = streakFromDays(days, freezesUsed);
  return {
    ...b,
    ...a,
    days,
    dayEvents,
    dayPoints,
    events,
    levels,
    achievements,
    freezesUsed,
    // Points are the sum of the days, never the last writer's total: 10 + 50 + 30
    // studied on two devices has to end in 90, not 40 (REVIEW-thermo-cuentas 1).
    points: Math.max(earned, Number(a.points) || 0, Number(b.points) || 0),
    streak,
    bestStreak: Math.max(bestStreak, Number(a.bestStreak) || 0, Number(b.bestStreak) || 0),
    lastDay,
  };
}

/**
 * Progress lists (placement history, hanzi alternates): union, de-duplicated by
 * value and ordered by date/day so every device keeps the same list.
 * No trimming: nothing in the app caps these lists, so a `slice` here only
 * dropped real results (two placement exams, one per device, merged to one —
 * REVIEW-thermo-cuentas-ronda-3 N5). A future cap belongs in the list's owner.
 */
export function mergeProgressList(local, remote) {
  if (!Array.isArray(local) || !Array.isArray(remote)) return null;
  const seen = new Map();
  for (const item of [...local, ...remote]) seen.set(canonical(item), item);
  const when = (item) => String(item?.date ?? item?.day ?? '');
  return [...seen.values()].sort((x, y) => when(x).localeCompare(when(y)));
}

/** Value merger per store (only for two live records of the same key). */
const MERGERS = {
  gamification: (local, remote) => mergeGamification(local, remote),
  progress: (local, remote) => mergeProgressList(local, remote),
};

/**
 * Winner of two versions of the SAME blob. Either side may be null/undefined
 * (record only exists on one device) — then the other one wins.
 * `preferLocal` = this key has an unsynced local edit, so it wins the conflict.
 */
export function mergeRecord(local, remote, { preferLocal = false } = {}) {
  if (!local) return remote;
  if (!remote) return local;

  const localDeleted = isDeleted(local);
  const remoteDeleted = isDeleted(remote);

  // Both alive and the store knows how to combine values (points, lists).
  const merge = localDeleted || remoteDeleted ? null : MERGERS[local.store];
  if (merge) {
    const value = merge(local.value, remote.value);
    if (value != null) {
      const base = preferLocal || ts(local) >= ts(remote) ? local : remote;
      return { ...base, value };
    }
  }

  if (localDeleted !== remoteDeleted) {
    // A deletion against a live value stays a time comparison: a device that
    // deliberately deleted a card must not be undone by an older edit.
    const a = ts(local);
    const b = ts(remote);
    if (a !== b) return a > b ? local : remote;
    return localDeleted ? local : remote; // tie: the tombstone wins
  }

  // Both live srs cards: more reviews is the truth, clock skew or not.
  if (!localDeleted && local.store === 'srs' && remote.store === 'srs') {
    const lr = reviewsOf(local);
    const rr = reviewsOf(remote);
    if (lr !== rr) return lr > rr ? local : remote;
  }

  if (preferLocal) return local;

  const a = ts(local);
  const b = ts(remote);
  if (a !== b) return a > b ? local : remote;
  // Exact tie (same millisecond): same answer on every device, both orders.
  if (localDeleted) return local; // identical tombstones
  return stableValue(local) >= stableValue(remote) ? local : remote;
}

/**
 * Merges two record lists (same or different keys) into the winning set.
 * Records present on only one side are kept as-is; the local side wins ties.
 * `dirty` holds the ids (store\0key) with an unsynced local change.
 */
export function mergeAll(local = [], remote = [], { dirty = null } = {}) {
  const merged = new Map();
  for (const record of local) merged.set(recordKey(record), record);
  for (const record of remote) {
    const key = recordKey(record);
    const previous = merged.get(key);
    const preferLocal = Boolean(dirty?.has?.(key));
    merged.set(key, previous ? mergeRecord(previous, record, { preferLocal }) : record);
  }
  return [...merged.values()];
}
