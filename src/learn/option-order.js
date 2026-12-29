/**
 * option-order.js — where the right answer sits in a multiple-choice exercise.
 *
 * Two related jobs, both pure (no DOM, no storage, no randomness outside the
 * injected seed) so they are unit-testable in Node:
 *
 *   1. Runtime: `displayOptions(exercise, seed)` shuffles the options each time
 *      a question is shown. The seed is built from the exercise id + attempt
 *      (`optionSeed`), so the order is reproducible for a given attempt and the
 *      right answer moves between attempts. The data is never touched: grading
 *      still compares the clicked text with `exercise.answer`.
 *
 *   2. Data: `keyPositionReport`/`keyPositionWarnings` count where the answer
 *      sits in the committed lessons; `spreadLessonKeys` reorders the source
 *      `options` arrays so no position holds more than 40 % of a lesson's keys.
 *      It is deterministic and idempotent (the target position depends only on
 *      the lesson id and the question's ordinal, never on the current order).
 *
 * Exercises whose options are relational («both», «all of the above»,
 * «ambas son correctas», «todas las anteriores») must never be shuffled: their
 * meaning depends on the order of the other options (REVIEW.md apartado 4).
 */
import { shuffle } from '../random.js';

/** Exercises that can hold an option list. */
export const CHOICE_TYPES = ['choose', 'listen'];

/** Answers that refer to the other options; their order must stay fixed. */
const RELATIVE_OPTIONS = [
  /^\s*both are (correct|right|true)\b/i,
  /^\s*(all|none) of (the )?above\b/i,
  /^\s*(all|none) of (them|these)\b/i,
  /^\s*(ambas|ambos) (son|están|estan) (correct|bien|cierto)/i,
  /^\s*ambas\b/i,
  /^\s*las dos (anteriores|primeras|respuestas)\b/i,
  /^\s*(todas|todos) (las |los )?anteriores\b/i,
  /^\s*(ninguna|ninguno) de (las|los) anteriores\b/i,
];

/** True when one option only makes sense next to the others. */
export function isRelativeOption(value) {
  const text = String(value ?? '');
  return RELATIVE_OPTIONS.some((pattern) => pattern.test(text));
}

/** True when the exercise must keep its declared option order. */
export function hasRelativeOptions(options) {
  return (Array.isArray(options) ? options : []).some(isRelativeOption);
}

/** 32-bit FNV-1a hash of a string, used to turn a seed into a generator. */
export function hashSeed(input) {
  const text = String(input ?? '');
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** Small deterministic generator (mulberry32): same seed, same sequence. */
export function makeRng(seed) {
  let state = hashSeed(seed);
  return function rng() {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seed for one exercise at one attempt: `<lesson>#<index>#<attempt>`. */
export function optionSeed(lessonId, index, attempt) {
  return `${lessonId}#${index}#${attempt}`;
}

/**
 * The options in the order to paint them for `seed`. Returns a fresh array
 * (never the caller's), and the declared order for relational-option
 * exercises, exercises with fewer than two options or without the answer.
 */
export function displayOptions(exercise, seed = '') {
  const options = Array.isArray(exercise?.options) ? exercise.options.map((value) => String(value)) : [];
  const answer = exercise?.answer === undefined || exercise?.answer === null ? '' : String(exercise.answer);
  if (options.length < 2 || !options.includes(answer) || hasRelativeOptions(options)) return options;
  return shuffle(options, makeRng(`${seed}\u0000${answer}`));
}

/** `{ counts, total }`: how many answers sit at each 0-based option position. */
export function keyPositions(lesson) {
  const counts = [];
  let total = 0;
  for (const exercise of Array.isArray(lesson?.exercises) ? lesson.exercises : []) {
    if (!CHOICE_TYPES.includes(exercise?.type) || !Array.isArray(exercise.options)) continue;
    const position = exercise.options.indexOf(exercise.answer);
    if (position < 0) continue;
    counts[position] = (counts[position] ?? 0) + 1;
    total += 1;
  }
  return { counts, total };
}

/**
 * Lessons whose key sits at one position more than `threshold` of the time.
 * `minQuestions` defaults to 5: with fewer questions and three options a
 * position mathematically cannot stay at or below 40 % (2 of 4 = 50 %), so
 * such lessons are reported as `tooSmallForThreshold` instead of warned.
 */
export function keyPositionWarnings(lesson, { threshold = 0.4, minQuestions = 5 } = {}) {
  const { counts, total } = keyPositions(lesson);
  const id = lesson?.id ?? '';
  if (total < minQuestions) return { lessonId: id, total, tooSmallForThreshold: total > 0, warnings: [] };
  const warnings = [];
  counts.forEach((count, position) => {
    const share = count / total;
    if (share > threshold) warnings.push({ lessonId: id, position, count, total, share });
  });
  return { lessonId: id, total, tooSmallForThreshold: false, warnings };
}

/**
 * Report over many lessons: per-lesson warnings plus the aggregate position
 * counts. `threshold` applies to the aggregate too.
 */
export function keyPositionReport(lessons = [], { threshold = 0.4, minQuestions = 5 } = {}) {
  const perLesson = [];
  const counts = [];
  let total = 0;
  for (const lesson of Array.isArray(lessons) ? lessons : []) {
    const entry = keyPositionWarnings(lesson, { threshold, minQuestions });
    perLesson.push(entry);
    const keys = keyPositions(lesson);
    keys.counts.forEach((count, position) => {
      counts[position] = (counts[position] ?? 0) + count;
    });
    total += keys.total;
  }
  const warnings = perLesson.flatMap((entry) => entry.warnings);
  counts.forEach((count, position) => {
    if (total > 0 && count / total > threshold) {
      warnings.push({ lessonId: 'all', position, count, total, share: count / total });
    }
  });
  return { counts, total, perLesson, warnings };
}

/** The answer moved to `target`, the other options keeping their order. */
export function placeAnswer(options, answer, target) {
  const list = (Array.isArray(options) ? options : []).map((value) => String(value));
  const key = String(answer ?? '');
  const at = Math.max(0, Math.min(Number.isInteger(target) ? target : 0, list.length - 1));
  const rest = list.filter((value, index) => list.indexOf(key) !== index);
  rest.splice(at, 0, key);
  return rest;
}

/**
 * The lesson with every choice question's answer moved to a spread-out
 * position: question k of a lesson goes to position `(hash(lesson.id) + k) %
 * options.length`. Deterministic and idempotent — the target does not depend on
 * the current order and the question ordinal does not change when options move.
 */
export function spreadLessonKeys(lesson) {
  if (!lesson || !Array.isArray(lesson.exercises)) return lesson;
  const base = hashSeed(lesson.id ?? '');
  let k = 0;
  const exercises = lesson.exercises.map((exercise) => {
    const options = exercise?.options;
    if (!Array.isArray(options) || options.length < 2) return exercise;
    if (!options.includes(exercise.answer)) return exercise;
    if (hasRelativeOptions(options)) return exercise;
    const target = (base + k) % options.length;
    k += 1;
    const next = placeAnswer(options, exercise.answer, target);
    const unchanged = next.length === options.length && next.every((value, i) => value === options[i]);
    return unchanged ? exercise : { ...exercise, options: next };
  });
  return { ...lesson, exercises };
}
