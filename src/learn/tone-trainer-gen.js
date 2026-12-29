/**
 * tone-trainer-gen.js — pure generator for the per-syllable tone trainer.
 *
 * No DOM, no network, no storage: the caller loads the HSK word lists and the
 * audio index, calls these functions and persists the result through
 * src/storage.js. Same seed + same data + same answers = same session.
 *
 * The drill is the one from Dong Chinese's tone trainer: one word, its pinyin
 * without tones, and one column of tone buttons per syllable (jū jú jǔ jù / juē
 * jué juě juè jue). The learner picks one tone per column; the screen grades it
 * syllable by syllable.
 *
 * --------------------------------------------------------------- readings --
 *
 * The answer of every syllable is its DICTIONARY tone, never the sandhi one:
 *   一  is yī   in 一起 (yi4qi3 in the HSK file) and 一样 (yi2yang4)
 *   不  is bù   in 不是 (bu2shi4)
 *   你好 is 3+3 (it sounds 2+3): the answer stays 3+3, the screen adds a note.
 * erhua (哪儿 na3r5), two readings (长 cháng, zhǎng) and the neutral-tone words
 * with a second reading (东西, 多少, 地方…) are left out of the pool.
 *
 * ------------------------------------------------------------------ shapes --
 *
 * Pool (from buildPool):
 *   { words: [word, …] }
 *   word = { hanzi, pinyinNumeric, syllables: [{text, tone}], tones: [3,3],
 *            pinyin: 'nǐ hǎo', toneless: 'ni hao', pair: '3-3'|null,
 *            english, es?, level }
 *   1 to 4 syllables; HSK 1-3 always, HSK 4-6 only with a pre-generated file.
 *   `pair` is the first two tones (the 20-pair heat map), null for one syllable.
 *
 * Stats (from emptyStats; JSON-safe, store it with storage.set('progress',
 * STATS_KEY, stats)):
 *   { version: 2,
 *     pairs:     { '1-1': { attempts, correct, confusions: { '3-3': 2 } }, … },
 *     tones:     { '1'…'4','0': { attempts, correct } },     // per correct tone
 *     positions: { '1'…'4': { attempts, correct } },         // per syllable
 *     confusions:{ '3>2': 4 } }  // said 2 where the tone was 3 (any syllable)
 *   Version 1 (only `pairs`) is migrated on read: normalizeStats keeps it.
 *
 * Session (from createSession; JSON-safe):
 *   { version: 2, seed, mode: 'hanzi'|'ear', rounds: 10|20|0, round: 0,
 *     queue: [{ hanzi, dueRound }], lastWord }
 *
 * Round (from nextRound):
 *   { index, hanzi, pinyinNumeric, syllables, tones, pinyin, toneless, pair,
 *     columns: [[{tone, display}…]…],  // one array per syllable, 1-4 columns
 *     notes: ['33'|'yi'|'bu'…], review, english?, es?, level? }
 */
import { hashSeed, mulberry32 } from './exam-gen.js';

export { hashSeed, mulberry32 };

/** Shape version of the stats and session blobs. */
export const VERSION = 2;

/** The 20 pair keys, in the same order tone-pairs-data.js builds them. */
export const PAIR_KEYS = Object.freeze(
  [1, 2, 3, 4].flatMap((first) => [1, 2, 3, 4, 0].map((second) => `${first}-${second}`)),
);

/** Tone keys of the per-tone stats (0 = neutral). */
export const TONE_KEYS = Object.freeze(['1', '2', '3', '4', '0']);

/** Syllable positions a word may have. */
export const POSITION_KEYS = Object.freeze(['1', '2', '3', '4']);

/** Trainer modes: the Dong Chinese view, and the blind listening one. */
export const MODES = Object.freeze(['hanzi', 'ear']);

/** Round counts a session may offer; 0 means no limit. */
export const SESSION_ROUNDS = Object.freeze([10, 20, 0]);

/** A failed word comes back this many rounds later (inclusive). */
export const REPEAT_DELAY = Object.freeze([3, 6]);

/** Longest word the drill serves. */
export const MAX_SYLLABLES = 4;

/** Suggested storage slot (src/storage.js): storage.set(STATS_STORE, STATS_KEY). */
export const STATS_STORE = 'progress';
export const STATS_KEY = 'tone-trainer';

/** HSK levels that may be used without their own audio file (TTS covers them). */
const CORE_LEVELS = Object.freeze([1, 2, 3]);
/** Failures waiting in the repeat queue at most (oldest dropped). */
const MAX_QUEUE = 12;

/**
 * Neutral-tone words that also have a common full-tone reading: the drill
 * cannot tell which one the audio says, so they stay out of the pool.
 */
export const AMBIGUOUS_NEUTRAL = Object.freeze([
  '东西', '多少', '地方', '大夫', '大方', '大意', '地道', '地下',
  '买卖', '对头', '精神', '生意', '运气', '本事', '点心', '人家', '火烧',
]);

/* ---------------------------------------------------------------- rng -- */

/** Seeded generator: `const rng = createRng(seed); rng() -> 0…1`. */
export function createRng(seed = 1) {
  return mulberry32(hashSeed(seed));
}

/** Fisher–Yates on a copy using the given rng (0…1 generator). */
export function shuffle(list, rng = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ------------------------------------------------------------ syllables -- */

const SYLLABLE_RE = /[a-züv]+[0-5]?/giu;

/** 'ü' spelling variants -> ü. */
function normalizeUmlaut(text) {
  return String(text).replace(/u:/giu, 'ü').replace(/v/giu, 'ü');
}

/**
 * Split a pinyinNumeric string into syllables: 'Bei3jing1' -> [{text:'bei',
 * tone:3}, {text:'jing', tone:1}]. A syllable with no tone digit (the HSK
 * files write the neutral tone as 'zi') is tone 0. Returns [] for erhua, two
 * readings, unknown letters and anything longer than MAX_SYLLABLES.
 */
export function parseSyllables(value) {
  if (typeof value !== 'string') return [];
  const text = value.trim().replace(/u:/giu, 'ü');
  if (!text || !/^[a-züv0-5\s'-]+$/iu.test(text)) return [];
  const parts = text.match(SYLLABLE_RE) ?? [];
  if (!parts.length || parts.length > MAX_SYLLABLES) return [];
  if (!parts.some((part) => /[0-5]$/.test(part))) return [];
  if (parts.some((part) => /^r[0-5]?$/iu.test(part))) return [];
  const rest = text.replace(SYLLABLE_RE, '');
  if (!/^[\s'-]*$/.test(rest)) return [];
  return parts.map((part) => {
    const digit = /([0-5])$/.exec(part);
    return {
      text: normalizeUmlaut(part.replace(/[0-5]$/, '')).toLowerCase(),
      tone: digit ? Number(digit[1]) % 5 : 0,
    };
  });
}

/**
 * Syllables of a word, with the dictionary tone as the answer and the sandhi
 * marks the HSK list already applied undone (一 -> 1st, 不 + 4th -> 4th).
 * Returns null when the word has no clean reading or an ambiguous neutral.
 */
export function wordSyllables(item) {
  const hanzi = typeof item?.hanzi === 'string' ? item.hanzi.trim() : '';
  if (!hanzi) return null;
  const chars = [...hanzi];
  const parsed = parseSyllables(item?.pinyinNumeric);
  if (!parsed.length || parsed.length !== chars.length) return null;
  if (parsed.length === 1 && parsed[0].tone === 0) return null; // 的, 了, 吗…
  if (parsed[0].tone === 0) return null; // neutral only from the 2nd syllable
  if (parsed.at(-1).tone === 0 && AMBIGUOUS_NEUTRAL.includes(hanzi)) return null;
  const syllables = parsed.map((syllable, i) => {
    let tone = syllable.tone;
    let sandhi = null;
    if (chars[i] === '一' && (tone === 2 || tone === 4)) {
      tone = 1;
      sandhi = 'yi';
    } else if (chars[i] === '不' && tone === 2) {
      tone = 4;
      sandhi = 'bu';
    }
    return { text: syllable.text, tone, sandhi };
  });
  return syllables;
}

/** Tone-pair key of a two-syllable word ({ tones }), or null. */
export function pairKeyOfTones(tones) {
  return Array.isArray(tones) && tones.length >= 2 ? `${tones[0]}-${tones[1]}` : null;
}

/** Tone-pair key of a pinyinNumeric string ('ni3 hao3' -> '3-3'), or null. */
export function pairKeyOf(pinyinNumeric) {
  return pairKeyOfTones(parseSyllables(pinyinNumeric).map((syllable) => syllable.tone));
}

/** Tone-pair key of a word object, or null. */
export function pairKeyOfWord(word) {
  return pairKeyOf(word?.pinyinNumeric);
}

/* ------------------------------------------------------------- pinyin -- */

const MARKS = Object.freeze({
  a: 'āáǎà', o: 'ōóǒò', e: 'ēéěè', i: 'īíǐì', u: 'ūúǔù', 'ü': 'ǖǘǚǜ',
});

/** Index of the vowel that carries the tone mark (a, e, ou's o, else the last). */
function markIndex(word) {
  const a = word.indexOf('a');
  if (a >= 0) return a;
  const e = word.indexOf('e');
  if (e >= 0) return e;
  const ou = word.indexOf('ou');
  if (ou >= 0) return ou;
  for (let i = word.length - 1; i >= 0; i -= 1) {
    if ('aeiouü'.includes(word[i])) return i;
  }
  return -1;
}

/**
 * One syllable with its tone mark: toneMark('jue', 2) -> 'jué'.
 * Tone 0 (neutral) and syllables without a vowel come back unchanged.
 */
export function toneMark(text, tone) {
  const word = normalizeUmlaut(text).toLowerCase();
  const n = Number(tone);
  if (!Number.isInteger(n) || n < 1 || n > 4) return word;
  const index = markIndex(word);
  if (index < 0) return word;
  return word.slice(0, index) + MARKS[word[index]][n - 1] + word.slice(index + 1);
}

/** Tone buttons of one column: 1-4, plus the neutral 5th from the 2nd syllable. */
export function columnTones(index) {
  return index === 0 ? [1, 2, 3, 4] : [1, 2, 3, 4, 0];
}

/** One array of {tone, display} per syllable: the button columns of a word. */
export function columnsOf(syllables) {
  return (syllables ?? []).map((syllable, index) => columnTones(index).map((tone) => ({
    tone,
    display: toneMark(syllable.text, tone),
  })));
}

/** The coloured pinyin of the answer: [{text, tone, display}] per syllable. */
export function answerSyllables(syllables) {
  return (syllables ?? []).map((syllable) => ({
    text: syllable.text,
    tone: syllable.tone,
    display: toneMark(syllable.text, syllable.tone),
  }));
}

/** Toneless pinyin of the word: 'ju jue'. */
export function tonelessPinyin(syllables) {
  return (syllables ?? []).map((syllable) => syllable.text).join(' ');
}

/** Toned pinyin of the word: 'jù jué'. */
export function tonedPinyin(syllables) {
  return answerSyllables(syllables).map((syllable) => syllable.display).join(' ');
}

/** Notes a word deserves: '33', 'yi', 'bu' (deduplicated, in that order). */
export function sandhiNotes(syllables) {
  const notes = [];
  const list = syllables ?? [];
  for (let i = 1; i < list.length; i += 1) {
    if (list[i - 1].tone === 3 && list[i].tone === 3) notes.push('33');
  }
  for (const syllable of list) {
    if (syllable.sandhi === 'yi') notes.push('yi');
    if (syllable.sandhi === 'bu') notes.push('bu');
  }
  return [...new Set(notes)];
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
 * Words the trainer may play: 1 to 4 clean syllables, with audio.
 *
 * @param {Array} items  HSK items ({hanzi, pinyinNumeric, english, level?}).
 * @param {{audioIndex?: object, hasAudio?: (hanzi: string) => boolean,
 *          ttsAvailable?: boolean}} [options]
 * @returns {{words: Array}}
 */
export function buildPool(items, { audioIndex, hasAudio, ttsAvailable = false } = {}) {
  const plays = audioProbe({ audioIndex, hasAudio });
  const words = [];
  const seen = new Set();
  for (const item of items ?? []) {
    const hanzi = typeof item?.hanzi === 'string' ? item.hanzi.trim() : '';
    if (!hanzi || seen.has(hanzi)) continue;
    const syllables = wordSyllables({ ...item, hanzi });
    if (!syllables) continue;
    const level = Number.isFinite(Number(item.level)) ? Number(item.level) : CORE_LEVELS[0];
    const hasFile = Boolean(plays(hanzi));
    // HSK 4-6 only when the file already exists: TTS is a fallback, not a plan.
    if (!hasFile && (level > CORE_LEVELS.at(-1) || !ttsAvailable)) continue;
    const tones = syllables.map((syllable) => syllable.tone);
    const word = {
      hanzi,
      pinyinNumeric: String(item.pinyinNumeric ?? '').trim(),
      syllables,
      tones,
      pinyin: tonedPinyin(syllables),
      toneless: tonelessPinyin(syllables),
      pair: pairKeyOfTones(tones),
      english: '',
      level,
    };
    const english = item.english;
    if (typeof english === 'string' && english.trim()) word.english = english.trim();
    else if (Array.isArray(english) && english.filter(Boolean).length) word.english = english.filter(Boolean).join('; ');
    if (typeof item.es === 'string' && item.es.trim()) word.es = item.es.trim();
    words.push(word);
    seen.add(hanzi);
  }
  return { words };
}

/** Pair keys that have at least one word in the pool, in PAIR_KEYS order. */
export function poolPairs(pool) {
  const present = new Set((pool?.words ?? []).map((word) => word.pair).filter(Boolean));
  return PAIR_KEYS.filter((key) => present.has(key));
}

/** Words with exactly `count` syllables (the screen offers 1 to 4). */
export function wordsWithSyllables(pool, count) {
  return (pool?.words ?? []).filter((word) => word.tones.length === count);
}

/* --------------------------------------------------------------- stats -- */

const emptyEntry = () => ({ attempts: 0, correct: 0 });

/** Fresh, empty stats: the 20 pairs plus the per-tone and per-position grids. */
export function emptyStats() {
  const pairs = {};
  for (const key of PAIR_KEYS) pairs[key] = { attempts: 0, correct: 0, confusions: {} };
  const tones = {};
  for (const key of TONE_KEYS) tones[key] = emptyEntry();
  const positions = {};
  for (const key of POSITION_KEYS) positions[key] = emptyEntry();
  return { version: VERSION, pairs, tones, positions, confusions: {} };
}

/** Non-negative integer, or 0 for anything unusable. */
function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Tone confusion key 'correct>answered' -> [correct, answered], or null. */
export function parseConfusionKey(key) {
  const match = /^([0-4])>([0-4])$/.exec(String(key ?? ''));
  if (!match) return null;
  const [correct, answered] = [Number(match[1]), Number(match[2])];
  return correct === answered ? null : [correct, answered];
}

/** Repair one {attempts, correct} entry. */
function normalizeEntry(entry) {
  const attempts = count(entry?.attempts);
  return { attempts, correct: Math.min(count(entry?.correct), attempts) };
}

/**
 * Repair whatever storage returned: unknown keys dropped, counters clamped,
 * every key restored. A version-1 blob (pairs only) is migrated: its pairs are
 * kept and the new tone/position/confusion grids start empty.
 */
export function normalizeStats(value) {
  const out = emptyStats();
  if (!value || typeof value !== 'object') return out;
  const pairs = value.pairs;
  if (pairs && typeof pairs === 'object') {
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
  }
  if (value.tones && typeof value.tones === 'object') {
    for (const key of TONE_KEYS) out.tones[key] = normalizeEntry(value.tones[key]);
  }
  if (value.positions && typeof value.positions === 'object') {
    for (const key of POSITION_KEYS) out.positions[key] = normalizeEntry(value.positions[key]);
  }
  if (value.confusions && typeof value.confusions === 'object') {
    for (const [key, n] of Object.entries(value.confusions)) {
      if (!parseConfusionKey(key)) continue;
      const hits = count(n);
      if (hits) out.confusions[key] = hits;
    }
  }
  return out;
}

/** Accuracy of an entry (0…1), or null when it was never answered. */
export function accuracyOf(entry) {
  const attempts = count(entry?.attempts);
  return attempts ? Math.min(count(entry?.correct), attempts) / attempts : null;
}

/**
 * Pure per-pair update: returns a NEW stats object, the input is untouched.
 * `answered` is the pair the learner chose (defaults to `pair`).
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

/** Bump one {attempts, correct} entry of a stats grid. */
function bump(grid, key, correct) {
  const entry = grid[key] ?? emptyEntry();
  return { ...grid, [key]: { attempts: entry.attempts + 1, correct: entry.correct + (correct ? 1 : 0) } };
}

/**
 * Pure update of one answered round: the pair (first two syllables), each
 * correct tone, the syllable position, and the wrong tone said where a right
 * one was. `picks` holds the tone chosen per syllable (null = skipped).
 *
 * @returns {object} New, serializable stats (the input is untouched).
 */
export function recordRound(stats, round, picks) {
  const tones = Array.isArray(round?.tones) ? round.tones : [];
  let out = normalizeStats(stats);
  const chosen = tones.map((tone, i) => (Number.isInteger(picks?.[i]) ? picks[i] : null));
  if (round?.pair) {
    const answered = chosen[0] !== null && chosen[1] !== null ? `${chosen[0]}-${chosen[1]}` : null;
    out = recordAnswer(out, { pair: round.pair, answered, correct: answered === round.pair });
  }
  let confusions = { ...out.confusions };
  for (let i = 0; i < tones.length; i += 1) {
    const correct = chosen[i] === tones[i];
    out = { ...out, tones: bump(out.tones, String(tones[i]), correct) };
    out = { ...out, positions: bump(out.positions, String(i + 1), correct) };
    if (!correct && chosen[i] !== null && chosen[i] !== tones[i]) {
      const key = `${tones[i]}>${chosen[i]}`;
      confusions[key] = (confusions[key] ?? 0) + 1;
    }
  }
  return { ...out, confusions };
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

/** One row per tone: {key, attempts, correct, accuracy}. */
export function toneRows(stats) {
  const base = normalizeStats(stats);
  return TONE_KEYS.map((key) => ({ key, ...base.tones[key], accuracy: accuracyOf(base.tones[key]) }));
}

/** One row per syllable position (1…4). */
export function positionRows(stats) {
  const base = normalizeStats(stats);
  return POSITION_KEYS.map((key) => ({ key, ...base.positions[key], accuracy: accuracyOf(base.positions[key]) }));
}

/** The most frequent tone confusions, worst first: [{correct, answered, count}]. */
export function topToneConfusions(stats, { count: limit = 3 } = {}) {
  const base = normalizeStats(stats);
  return Object.entries(base.confusions)
    .map(([key, n]) => {
      const [correct, answered] = parseConfusionKey(key);
      return { correct, answered, count: n };
    })
    .sort((a, b) => b.count - a.count || a.correct - b.correct || a.answered - b.answered)
    .slice(0, Math.max(0, limit));
}

/** Whole-deck pair counters: { answers, correct, accuracy|null }. */
export function pairTotals(stats) {
  const base = normalizeStats(stats);
  let answers = 0;
  let correct = 0;
  for (const key of PAIR_KEYS) {
    answers += base.pairs[key].attempts;
    correct += base.pairs[key].correct;
  }
  return { answers, correct, accuracy: answers ? correct / answers : null };
}

/* ------------------------------------------------------------- session -- */

/**
 * Start a session. `rounds` is 10, 20 or 0 (no limit); `mode` is 'hanzi' or
 * 'ear'.
 */
export function createSession({ seed = 1, mode = 'hanzi', rounds = 10 } = {}) {
  if (!MODES.includes(mode)) throw new TypeError(`unknown trainer mode: ${mode}`);
  const size = Number(rounds);
  if (!Number.isInteger(size) || size < 0) throw new TypeError(`bad round count: ${rounds}`);
  return { version: VERSION, seed, mode, rounds: size, round: 0, queue: [], lastWord: null };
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

/* --------------------------------------------------------------- round -- */

/** One word, avoiding the previous round's word when possible. */
function pickWord(words, avoid, rng) {
  const fresh = words.length > 1 && avoid ? words.filter((word) => word.hanzi !== avoid) : words;
  const list = fresh.length ? fresh : words;
  return list[Math.floor(rng() * list.length)];
}

/** First queued failure that is due and still in the pool. */
function dueFromQueue(session, pool) {
  const due = (session?.queue ?? [])
    .filter((entry) => entry.dueRound <= session.round
      && (pool?.words ?? []).some((word) => word.hanzi === entry.hanzi))
    .sort((a, b) => a.dueRound - b.dueRound);
  return due[0] ?? null;
}

/** Turn a pool word into the round the screen draws. */
export function roundOfWord(word, { index = 0, review = false } = {}) {
  return {
    index,
    hanzi: word.hanzi,
    pinyinNumeric: word.pinyinNumeric,
    syllables: word.syllables.map((syllable) => ({ text: syllable.text, tone: syllable.tone })),
    tones: [...word.tones],
    pinyin: word.pinyin,
    toneless: word.toneless,
    pair: word.pair,
    columns: columnsOf(word.syllables),
    notes: sandhiNotes(word.syllables),
    review,
    ...(word.english ? { english: word.english } : {}),
    ...(word.es ? { es: word.es } : {}),
    ...(word.level ? { level: word.level } : {}),
  };
}

/**
 * Serve the next round. Pure: returns `{ session, round }` with a NEW session
 * (round + 1, consumed queue entry). `round` is null when the session is over.
 */
export function nextRound(session, { pool } = {}) {
  if (isSessionDone(session)) return { session, round: null };
  const words = pool?.words ?? [];
  if (!words.length) throw new Error('the pool has no playable words');
  const rng = createRng(`${session.seed}:trainer:${session.round}`);
  const queued = dueFromQueue(session, pool);
  const word = queued
    ? words.find((entry) => entry.hanzi === queued.hanzi)
    : pickWord(words, session.lastWord ?? null, rng);
  const round = roundOfWord(word, { index: session.round, review: Boolean(queued) });
  const queue = queued ? session.queue.filter((entry) => entry !== queued) : session.queue ?? [];
  return {
    session: { ...session, round: session.round + 1, queue, lastWord: word.hanzi },
    round,
  };
}

/** Queue a failed word 3–6 rounds ahead (replacing an older copy of it). */
export function scheduleRepeat(session, round, { minDelay = REPEAT_DELAY[0], maxDelay = REPEAT_DELAY[1] } = {}) {
  const rng = createRng(`${session.seed}:repeat:${round.index}:${round.hanzi}`);
  const span = Math.max(0, maxDelay - minDelay);
  const delay = minDelay + Math.floor(rng() * (span + 1));
  const queue = (session.queue ?? []).filter((item) => item.hanzi !== round.hanzi);
  queue.push({ hanzi: round.hanzi, dueRound: round.index + delay });
  queue.sort((a, b) => a.dueRound - b.dueRound);
  return { ...session, queue: queue.slice(0, MAX_QUEUE) };
}

/**
 * Grade one round: `picks` holds the tone chosen per syllable (null = skipped).
 *
 * @returns {{session, stats, correct, perSyllable: boolean[], picks: number[]}}
 *          Both are serializable; a word with any wrong syllable comes back
 *          REPEAT_DELAY[0]…REPEAT_DELAY[1] rounds later.
 */
export function answerRound(session, round, picks, { stats = emptyStats() } = {}) {
  const tones = Array.isArray(round?.tones) ? round.tones : [];
  const chosen = tones.map((tone, i) => (Number.isInteger(picks?.[i]) ? picks[i] : null));
  const perSyllable = tones.map((tone, i) => chosen[i] === tone);
  const correct = tones.length > 0 && perSyllable.every(Boolean);
  const nextStats = recordRound(stats, round, chosen);
  const nextSession = correct ? session : scheduleRepeat(session, round);
  return { session: nextSession, stats: nextStats, correct, perSyllable, picks: chosen };
}
