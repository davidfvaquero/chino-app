/**
 * tone-trainer-gen.js — pure generator for the tone-pair trainer.
 *
 * No DOM, no network, no storage: the caller loads the HSK word lists and the
 * audio index, calls these functions and persists the results through
 * src/storage.js. Same seed + same data + same answers = same session.
 *
 * The screen (tone-pairs.js / a future trainer view) only decides what to draw.
 *
 * Pair keys use the same criterion as src/learn/tone-pairs-data.js: the tones
 * *as written* (tone 5/0 = neutral), so 你好 (ni3 hao3) is key '3-3' and its
 * sandhi note stays attached to the word; sandhi never invents a '2-3' key.
 *
 * ------------------------------------------------------------------ shapes --
 *
 * Pool (from buildPool):
 *   { pairs: { '1-1': [word, …], … },   // only pairs that have words
 *     words: [word, …] }                 // flat, one entry per hanzi
 *   word = { hanzi, pinyin, pinyinNumeric, english, es?, level, pair }
 *   Only two-syllable words with a hanzi, a reading and audio (pre-generated
 *   file, or TTS when the browser has it). HSK 1-3 always; HSK 4-6 only when
 *   a pre-generated file exists.
 *
 * Stats (from emptyStats; JSON-safe, store it with storage.set('progress',
 * STATS_KEY, stats)):
 *   { version: 1,
 *     pairs: { '1-1': { attempts: 0, correct: 0, confusions: { '3-3': 2 } }, … } }
 *   `confusions` counts the wrong answer: pair '2-3' answered as '3-3' adds
 *   stats.pairs['2-3'].confusions['3-3'] += 1. All 20 keys always exist, so
 *   the shape survives a round-trip through JSON / structuredClone.
 *
 * Session (from createSession; JSON-safe):
 *   { version: 1, seed: 1, mode: 'easy'|'all'|'weak',
 *     rounds: 10 | 20 | 0,          // 0 = no limit
 *     round: 0,                      // rounds already served
 *     easyPairs: ['1-1', …],         // 4 keys, only in `easy` mode
 *     queue: [ { …word, dueRound: 7 } ],
 *     lastWord: '你好' }              // avoids serving the same word twice
 *
 * Round (from nextRound):
 *   { index, hanzi, pinyin, pinyinNumeric, english, es?, level,
 *     pair, options: [4 keys], review: boolean }
 *   `pair` is the answer; `review` marks a repeated failure.
 *
 * Modes: `easy` picks its options from 4 fixed pairs, `all` from the 20, and
 * `weak` serves 70 % of the rounds from the 3 worst pairs and 30 % from the
 * rest (see worstPairs / practiceShare).
 */
import { extraerTonos } from './tone-pairs-data.js';
import { hashSeed, mulberry32 } from './exam-gen.js';

export { hashSeed, mulberry32 };

/** Shape version of the stats and session blobs. */
export const VERSION = 1;

/** The 20 pair keys, in the same order tone-pairs-data.js builds them. */
export const PAIR_KEYS = Object.freeze(
  [1, 2, 3, 4].flatMap((first) => [1, 2, 3, 4, 0].map((second) => `${first}-${second}`)),
);

/** Trainer modes, easiest first. */
export const MODES = Object.freeze(['easy', 'all', 'weak']);

/** Round counts a session may offer; 0 means no limit. */
export const SESSION_ROUNDS = Object.freeze([10, 20, 0]);

/** Share of the rounds a `weak` session takes from the 3 worst pairs. */
export const WEAK_SHARE = 0.7;

/** A failed word comes back this many rounds later (inclusive). */
export const REPEAT_DELAY = Object.freeze([3, 6]);

/** "Mastered" = at least this many answers with a strictly higher accuracy. */
export const MASTERY = Object.freeze({ minAnswers: 10, accuracy: 0.9 });

/** Recommended mode after the current one. */
export const NEXT_MODE = Object.freeze({ easy: 'all', all: 'weak', weak: null });

/** Suggested storage slot (src/storage.js): storage.set(STATS_STORE, STATS_KEY). */
export const STATS_STORE = 'progress';
export const STATS_KEY = 'tone-trainer';

/** HSK levels that may be used without their own audio file (TTS covers them). */
const CORE_LEVELS = Object.freeze([1, 2, 3]);
/** Options per round (the practice grid is 2 × 2). */
const CHOICE_COUNT = 4;
/** Pair keys needed for a `weak` session. */
const WEAK_COUNT = 3;
/** Weight of a never-answered pair, relative to a mastered one. */
const WEIGHT_SPREAD = 4;
/** Attempts a pair needs before it may count as one of the worst. */
const MIN_ATTEMPTS = 5;
/** Failures waiting in the repeat queue at most (oldest dropped). */
const MAX_QUEUE = 12;
/** Pairs an `easy` session may offer. */
const EASY_PAIRS = 4;

/* ---------------------------------------------------------------- rng -- */

/** Seeded generator: `const rng = createRng(seed); rng() -> 0…1`. */
export function createRng(seed = 1) {
  return mulberry32(hashSeed(seed));
}

/**
 * Fisher–Yates on a copy using the given rng (0…1 generator).
 * Deterministic for a seeded rng; same helper shape as the rest of the app.
 */
export function shuffle(list, rng = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * One weighted draw. `weights` is a Map or plain object of key -> positive
 * number; missing keys weigh 1. Key order decides ties, so it must be stable.
 */
function weightedPick(keys, weights, rng) {
  const weightOf = (key) => {
    const value = weights instanceof Map ? weights.get(key) : weights?.[key];
    return Number.isFinite(value) && value > 0 ? value : 1;
  };
  const total = keys.reduce((sum, key) => sum + weightOf(key), 0);
  let roll = rng() * total;
  for (const key of keys) {
    roll -= weightOf(key);
    if (roll < 0) return key;
  }
  return keys[keys.length - 1];
}

/* --------------------------------------------------------------- pairs -- */

/**
 * Tone-pair key of a two-syllable pinyinNumeric string, or null.
 * Same criterion as tone-pairs-data.js (written tones, neutral = 0), so
 * 'ni3 hao3' -> '3-3' — never '2-3'.
 */
export function pairKeyOf(pinyinNumeric) {
  const tones = extraerTonos(pinyinNumeric);
  return tones.length === 2 ? `${tones[0]}-${tones[1]}` : null;
}

/** Tone-pair key of a word object ({ pinyinNumeric }), or null. */
export function pairKeyOfWord(word) {
  return pairKeyOf(word?.pinyinNumeric);
}

/* ---------------------------------------------------------------- pool -- */

/** Audio lookup: object index (audio/index.json) or predicate. */
function audioProbe({ audioIndex, hasAudio } = {}) {
  if (typeof hasAudio === 'function') return hasAudio;
  if (audioIndex && typeof audioIndex === 'object') {
    return (hanzi) => Object.prototype.hasOwnProperty.call(audioIndex, hanzi);
  }
  return () => false;
}

/**
 * Words the trainer may play, grouped by pair.
 *
 * @param {Array} items  HSK items ({hanzi, pinyin, pinyinNumeric, english, level?}).
 * @param {{audioIndex?: object, hasAudio?: (hanzi: string) => boolean,
 *          ttsAvailable?: boolean}} [options]
 * @returns {{pairs: Record<string, Array>, words: Array}}
 */
export function buildPool(items, { audioIndex, hasAudio, ttsAvailable = false } = {}) {
  const plays = audioProbe({ audioIndex, hasAudio });
  const pairs = {};
  const words = [];
  const seen = new Set();
  for (const item of items ?? []) {
    const hanzi = typeof item?.hanzi === 'string' ? item.hanzi.trim() : '';
    const pinyin = typeof item?.pinyin === 'string' ? item.pinyin.trim() : '';
    if (!hanzi || !pinyin || seen.has(hanzi)) continue;
    const pair = pairKeyOf(item.pinyinNumeric);
    if (!pair) continue; // one syllable, three syllables, erhua…
    const level = Number.isFinite(Number(item.level)) ? Number(item.level) : CORE_LEVELS[0];
    const hasFile = Boolean(plays(hanzi));
    // HSK 4-6 only when the file already exists: TTS is a fallback, not a plan.
    if (!hasFile && (level > CORE_LEVELS.at(-1) || !ttsAvailable)) continue;
    const word = { hanzi, pinyin, pinyinNumeric: String(item.pinyinNumeric ?? '').trim(), english: '', level, pair };
    const english = item.english;
    if (typeof english === 'string' && english.trim()) word.english = english.trim();
    else if (Array.isArray(english) && english.filter(Boolean).length) word.english = english.filter(Boolean).join('; ');
    if (typeof item.es === 'string' && item.es.trim()) word.es = item.es.trim();
    if (!pairs[pair]) pairs[pair] = [];
    pairs[pair].push(word);
    words.push(word);
    seen.add(hanzi);
  }
  return { pairs, words };
}

/** Pair keys that have at least one word in the pool, in PAIR_KEYS order. */
export function poolPairs(pool) {
  return PAIR_KEYS.filter((key) => (pool?.pairs?.[key]?.length ?? 0) > 0);
}

/** The 4 pairs an `easy` session uses: the ones with the most words. */
export function easyPairKeys(pool, { count = EASY_PAIRS } = {}) {
  const keys = poolPairs(pool);
  const size = (key) => pool.pairs[key].length;
  return [...keys]
    .sort((a, b) => size(b) - size(a) || PAIR_KEYS.indexOf(a) - PAIR_KEYS.indexOf(b))
    .slice(0, count)
    .sort((a, b) => PAIR_KEYS.indexOf(a) - PAIR_KEYS.indexOf(b));
}

/* --------------------------------------------------------------- stats -- */

/** Fresh, empty stats for the 20 pairs. */
export function emptyStats() {
  const pairs = {};
  for (const key of PAIR_KEYS) pairs[key] = { attempts: 0, correct: 0, confusions: {} };
  return { version: VERSION, pairs };
}

/** Non-negative integer, or 0 for anything unusable. */
function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Repair whatever storage returned: unknown pairs dropped, counters clamped,
 * all 20 keys restored. Never throws, so a corrupt blob cannot brick the UI.
 */
export function normalizeStats(value) {
  const out = emptyStats();
  const pairs = value?.pairs;
  if (!pairs || typeof pairs !== 'object') return out;
  for (const key of PAIR_KEYS) {
    const entry = pairs[key];
    if (!entry || typeof entry !== 'object') continue;
    const attempts = count(entry.attempts);
    const correct = Math.min(count(entry.correct), attempts);
    const confusions = {};
    if (entry.confusions && typeof entry.confusions === 'object') {
      for (const [answered, n] of Object.entries(entry.confusions)) {
        if (!PAIR_KEYS.includes(answered) || answered === key) continue;
        const hits = count(n);
        if (hits) confusions[answered] = hits;
      }
    }
    out.pairs[key] = { attempts, correct, confusions };
  }
  return out;
}

/** Accuracy of a pair entry (0…1), or null when it was never answered. */
export function accuracyOf(entry) {
  const attempts = count(entry?.attempts);
  return attempts ? Math.min(count(entry.correct), attempts) / attempts : null;
}

/**
 * Pure stats update: returns a NEW stats object, the input is untouched.
 *
 * @param {object} stats  From emptyStats() / normalizeStats().
 * @param {{pair: string, answered?: string, correct?: boolean}} answer
 *        `answered` is the pair key the learner picked (defaults to `pair`).
 * @returns {object} Serializable stats (storage.set('progress', STATS_KEY, …)).
 */
export function recordAnswer(stats, { pair, answered = pair, correct = answered === pair } = {}) {
  if (!PAIR_KEYS.includes(pair)) throw new TypeError(`unknown tone pair: ${pair}`);
  const base = normalizeStats(stats);
  const entry = base.pairs[pair];
  const attempts = entry.attempts + 1;
  const hits = entry.correct + (correct ? 1 : 0);
  const confusions = { ...entry.confusions };
  if (!correct && PAIR_KEYS.includes(answered) && answered !== pair) {
    confusions[answered] = (confusions[answered] ?? 0) + 1;
  }
  return {
    ...base,
    pairs: { ...base.pairs, [pair]: { attempts, correct: hits, confusions } },
  };
}

/** Most frequent wrong answer for a pair: { pair, count } or null. */
export function topConfusion(stats, pair) {
  const confusions = normalizeStats(stats).pairs[pair]?.confusions ?? {};
  let best = null;
  for (const [key, n] of Object.entries(confusions)) {
    if (!best || n > best.count || (n === best.count && PAIR_KEYS.indexOf(key) < PAIR_KEYS.indexOf(best.pair))) {
      best = { pair: key, count: n };
    }
  }
  return best;
}

/**
 * The worst pairs, weakest first.
 *
 * Pairs with `minAttempts` answers come first (accuracy ascending); if there
 * are fewer than `count` of them the list is completed with the least
 * practised pairs (unseen ones first), so a session always has material.
 *
 * @returns {Array<{pair:string, attempts:number, correct:number, accuracy:number|null}>}
 */
export function worstPairs(stats, { count = WEAK_COUNT, minAttempts = MIN_ATTEMPTS } = {}) {
  const base = normalizeStats(stats);
  const rows = PAIR_KEYS.map((pair) => {
    const entry = base.pairs[pair];
    return { pair, attempts: entry.attempts, correct: entry.correct, accuracy: accuracyOf(entry) };
  });
  const weak = rows
    .filter((row) => row.attempts >= minAttempts)
    .sort((a, b) => a.accuracy - b.accuracy || b.attempts - a.attempts || PAIR_KEYS.indexOf(a.pair) - PAIR_KEYS.indexOf(b.pair));
  const rest = rows
    .filter((row) => row.attempts < minAttempts)
    .sort((a, b) => a.attempts - b.attempts || PAIR_KEYS.indexOf(a.pair) - PAIR_KEYS.indexOf(b.pair));
  return [...weak, ...rest].slice(0, Math.max(0, count));
}

/** Accuracy of a pair with Laplace smoothing, so unseen pairs are not extreme. */
export function pairAccuracy(stats, pair) {
  const entry = normalizeStats(stats).pairs[pair] ?? { attempts: 0, correct: 0 };
  return (count(entry.correct) + 1) / (count(entry.attempts) + 2);
}

/**
 * Weight of a pair for the weighted draw: worse accuracy = heavier.
 * 1 (mastered) … 3 (never answered) … 5 (always wrong).
 */
export function pairWeight(stats, pair) {
  return 1 + WEIGHT_SPREAD * (1 - pairAccuracy(stats, pair));
}

/** Per-pair mastery: { attempts, correct, accuracy, mastered }. */
export function pairMastery(stats, pair) {
  const entry = normalizeStats(stats).pairs[pair] ?? { attempts: 0, correct: 0 };
  const accuracy = accuracyOf(entry);
  return {
    pair,
    attempts: entry.attempts,
    correct: entry.correct,
    accuracy,
    mastered: entry.attempts >= MASTERY.minAnswers && accuracy !== null && accuracy > MASTERY.accuracy,
  };
}

/**
 * Mastery of a whole mode (or of any set of pairs): the answers of those pairs
 * are pooled, and the mode counts as mastered with MASTERY.minAnswers answers
 * and a strictly higher accuracy than MASTERY.accuracy.
 */
export function modeMastery(stats, pairs) {
  const base = normalizeStats(stats);
  const keys = (pairs?.length ? pairs : PAIR_KEYS).filter((key) => PAIR_KEYS.includes(key));
  const attempts = keys.reduce((sum, key) => sum + base.pairs[key].attempts, 0);
  const correct = keys.reduce((sum, key) => sum + base.pairs[key].correct, 0);
  const accuracy = attempts ? correct / attempts : null;
  return {
    pairs: keys,
    attempts,
    correct,
    accuracy,
    mastered: attempts >= MASTERY.minAnswers && accuracy !== null && accuracy > MASTERY.accuracy,
  };
}

/**
 * Whether the learner is ready to move on (a hint for the UI, never a lock):
 * `mastered` for the current mode plus the recommended next mode.
 */
export function advanceHint(stats, session) {
  const mode = MODES.includes(session?.mode) ? session.mode : 'all';
  const pairs = mode === 'easy' && session?.easyPairs?.length ? session.easyPairs : PAIR_KEYS;
  const result = modeMastery(stats, pairs);
  return { ...result, mode, next: result.mastered ? NEXT_MODE[mode] : null };
}

/* ------------------------------------------------------------- session -- */

/**
 * Start a session. `rounds` is 10, 20 or 0 (no limit).
 * `pool` is only needed to pick the 4 pairs of `easy` mode; `easyPairs` can be
 * passed instead.
 */
export function createSession({ seed = 1, mode = 'all', rounds = 10, pool = null, easyPairs } = {}) {
  if (!MODES.includes(mode)) throw new TypeError(`unknown trainer mode: ${mode}`);
  const size = Number(rounds);
  if (!Number.isInteger(size) || size < 0) throw new TypeError(`bad round count: ${rounds}`);
  const pairs = mode === 'easy' ? [...(easyPairs ?? easyPairKeys(pool))] : [];
  return {
    version: VERSION,
    seed,
    mode,
    rounds: size,
    round: 0,
    easyPairs: pairs,
    queue: [],
    lastWord: null,
  };
}

/** Rounds already served / the limit (0 = no limit). */
export function sessionProgress(session) {
  const total = Number(session?.rounds) || 0;
  const done = Number(session?.round) || 0;
  return { round: done, total, remaining: total ? Math.max(0, total - done) : null, done: total > 0 && done >= total };
}

/** True when the session has served all its rounds (0 rounds = never done). */
export function isSessionDone(session) {
  return sessionProgress(session).done;
}

/** Pair keys a mode may serve, restricted to the pool. */
export function modePairs(session, pool) {
  const available = poolPairs(pool);
  const wanted = session?.mode === 'easy' ? session.easyPairs ?? [] : PAIR_KEYS;
  return available.filter((key) => wanted.includes(key));
}

/** Pairs that make up a `weak` session: the 3 worst playable ones. */
export function weakPairsOf(stats, pool, { count = WEAK_COUNT } = {}) {
  const available = poolPairs(pool);
  return worstPairs(stats, { count: PAIR_KEYS.length })
    .map((row) => row.pair)
    .filter((key) => available.includes(key))
    .slice(0, count);
}

/* --------------------------------------------------------------- round -- */

/** One word of a pair, avoiding the previous round's word when possible. */
function pickWord(words, avoid, rng) {
  const fresh = words.length > 1 ? words.filter((word) => word.hanzi !== avoid) : words;
  return fresh[Math.floor(rng() * fresh.length)] ?? words[0];
}

/**
 * Answer + distractors. `easy` mode only ever offers its 4 pairs; the other
 * modes prefer pairs that share a tone with the answer, then any other pair.
 */
export function optionKeys(answer, { session, pool, rng = Math.random } = {}) {
  const pairs = modePairs(session, pool);
  if (!pairs.includes(answer)) return [answer];
  if (session?.mode === 'easy') return shuffle(session.easyPairs.filter((key) => pairs.includes(key)), rng);
  const others = pairs.filter((key) => key !== answer);
  const near = others.filter((key) => key[0] === answer[0] || key[2] === answer[2]);
  const far = others.filter((key) => !near.includes(key));
  const distractors = [...shuffle(near, rng), ...shuffle(far, rng)].slice(0, CHOICE_COUNT - 1);
  return shuffle([answer, ...distractors], rng);
}

/**
 * Whether round `index` of a `weak` run is one of the 70 % slots. The plan is
 * drawn per block of 10 rounds from the session seed, so a 10-round run has
 * exactly 7 weak rounds and 3 from the rest, whatever the order of play.
 */
export function weakSlot(seed, index, blockSize = 10) {
  const size = Math.max(1, Math.round(blockSize));
  const block = Math.floor(index / size);
  const rng = createRng(`${seed}:share:${block}`);
  const weak = Math.round(size * WEAK_SHARE);
  const plan = shuffle(Array.from({ length: size }, (_, i) => i < weak), rng);
  return plan[index % size];
}

/** One weighted pair key; `weak` sessions take 70 % from the 3 worst pairs. */
function pickPair(session, { pool, stats, rng }) {
  const pairs = modePairs(session, pool);
  if (!pairs.length) return null;
  const weights = new Map(pairs.map((key) => [key, pairWeight(stats, key)]));
  if (session.mode !== 'weak') return weightedPick(pairs, weights, rng);
  const worst = weakPairsOf(stats, pool).filter((key) => pairs.includes(key));
  const rest = pairs.filter((key) => !worst.includes(key));
  const weakGoes = weakSlot(session.seed, session.round);
  if (weakGoes && worst.length) return weightedPick(worst, weights, rng);
  if (!weakGoes && rest.length) return weightedPick(rest, weights, rng);
  return weightedPick(pairs, weights, rng);
}

/** First queued failure that is due, or null. The queue is FIFO by dueRound. */
function dueFromQueue(session, pool) {
  const queue = session?.queue ?? [];
  const playable = (entry) => (pool?.pairs?.[entry.pair] ?? []).some((word) => word.hanzi === entry.hanzi);
  const due = queue
    .filter((entry) => entry.dueRound <= session.round && playable(entry))
    .sort((a, b) => a.dueRound - b.dueRound || queue.indexOf(a) - queue.indexOf(b));
  return due[0] ?? null;
}

/**
 * Serve the next round. Pure: returns `{ session, round }` with a NEW session
 * (round + 1, consumed queue entry). `round` is null when the session is over.
 * Each round draws from its own stream (seed + index), so the sequence does not
 * depend on how often the caller asks for options.
 */
export function nextRound(session, { pool, stats = emptyStats() } = {}) {
  if (isSessionDone(session)) return { session, round: null };
  const rng = createRng(`${session.seed}:trainer:${session.round}`);
  const queued = dueFromQueue(session, pool);
  const pair = queued ? queued.pair : pickPair(session, { pool, stats, rng });
  if (!pair) throw new Error('the pool has no playable words');

  const previous = session.lastWord ?? null;
  const word = queued
    ? { ...queued, dueRound: undefined }
    : pickWord(pool.pairs[pair], previous, rng);
  const round = {
    index: session.round,
    hanzi: word.hanzi,
    pinyin: word.pinyin,
    pinyinNumeric: word.pinyinNumeric,
    pair,
    options: optionKeys(pair, { session, pool, rng }),
    review: Boolean(queued),
  };
  for (const field of ['english', 'es', 'level']) if (word[field] !== undefined) round[field] = word[field];

  const queue = queued
    ? session.queue.filter((entry) => entry !== queued)
    : session.queue ?? [];
  return {
    session: { ...session, round: session.round + 1, queue, lastWord: word.hanzi },
    round,
  };
}

/**
 * Grade one answer and schedule the repeat of a failure.
 *
 * @param {object} session
 * @param {object} round     From nextRound().
 * @param {string} answered  Pair key the learner picked (may be null = skip).
 * @returns {{session: object, stats: object, correct: boolean}}
 *          Both are serializable; a failed word comes back
 *          REPEAT_DELAY[0]…REPEAT_DELAY[1] rounds later.
 */
export function answerRound(session, round, answered, { stats = emptyStats() } = {}) {
  const correct = answered === round?.pair;
  const nextStats = recordAnswer(stats, { pair: round.pair, answered, correct });
  if (correct) return { session, stats: nextStats, correct };
  return { session: scheduleRepeat(session, round), stats: nextStats, correct };
}

/** Queue a failed word 3–6 rounds ahead (replacing an older copy of it), deterministic. */
export function scheduleRepeat(session, round, { minDelay = REPEAT_DELAY[0], maxDelay = REPEAT_DELAY[1] } = {}) {
  const rng = createRng(`${session.seed}:repeat:${round.index}:${round.hanzi}`);
  const span = Math.max(0, maxDelay - minDelay);
  const delay = minDelay + Math.floor(rng() * (span + 1));
  const entry = {
    hanzi: round.hanzi,
    pinyin: round.pinyin,
    pinyinNumeric: round.pinyinNumeric,
    pair: round.pair,
    dueRound: round.index + delay,
  };
  for (const field of ['english', 'es', 'level']) if (round[field] !== undefined) entry[field] = round[field];
  const queue = (session.queue ?? []).filter((item) => item.hanzi !== round.hanzi);
  queue.push(entry);
  // Keep the nearest deadlines; a long losing streak cannot grow the queue forever.
  queue.sort((a, b) => a.dueRound - b.dueRound);
  return { ...session, queue: queue.slice(0, MAX_QUEUE) };
}

/**
 * Share of one run that should come from `weak`: 70 % of the rounds when the
 * session has enough rounds for it to mean something, checked by the tests.
 * Returns the expected counts for a run of `rounds` rounds (no limit -> null).
 */
export function practiceShare(rounds = 10) {
  const total = Number(rounds) || 0;
  if (!total) return null;
  return { weak: Math.round(total * WEAK_SHARE), rest: total - Math.round(total * WEAK_SHARE) };
}
