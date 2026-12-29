/**
 * Pure HSK placement logic. The caller loads data; this module has no I/O,
 * storage, DOM or timer. Same seed, input data and answer history = same path.
 *
 * createPlacement({ seed, hskByLevel, sentences = [] }) -> { size, banks }
 *   hskByLevel: keys 1..6 with shipped hsk/*.json payloads ({ items }) or arrays.
 *   sentences: flat array of shipped sentences/shards rows ({ zh, pinyin, en })
 *   or { hanzi, pinyin?, english }. Sentence types are skipped if unavailable
 *   at the current level. Load all six vocabulary lists before calling.
 * nextQuestion(exam, answers = []) -> question | null (end)
 *   Keep the answer records in order. Don't append until the user submits.
 *   Questions follow exam-gen.js shapes plus level and skill ('vocabulary',
 *   'listening', 'reading'). Type/section 'pinyin' has a hanzi prompt, a word,
 *   and marked-pinyin options; don't display the word's pinyin in the prompt.
 * recordAnswer(question, response) -> { question, outcome }
 *   Use the answer string (or token array for order); null means 'skip'.
 *   Correct: +1 HSK. Wrong: -1 HSK. Skip: stays at the same HSK.
 * estimateLevel(answers) -> { level, byLevel, bySkill, missedWords }
 *   level 0 means pre-HSK 1 (no level met the evidence threshold). Pick the
 *   highest level with >=4 scored answers and >=70% correct. If the nearest
 *   lower level with >=4 scored answers exists, their pooled rate must also
 *   reach 70%. Each bucket is { correct, total, skipped }; total excludes skips.
 *   missedWords contains distinct normalized words from wrong (not skipped)
 *   answers with an identifiable target word; full-sentence misses add none.
 * recommendStart(result, lessonIndexes = {}) -> { targetLevel, level, lessonId, missedWords }
 *   Pass existing lesson index payloads keyed by 'hsk1', 'hsk2', etc.
 *   Target the next HSK (capped at 6), starting with its first indexed lesson.
 *   If unavailable, use the closest lower index as review; without any such
 *   index, return targetLevel as level and lessonId: null (vocabulary only).
 */
import {
  buildExam, CHOICE_COUNT, examSentence, gradeAnswer, isWord, makeRng, normalizeWord,
  shuffle, uniqueOptions,
} from './exam-gen.js';
import { syllableToMarks, tonelessKey } from '../pinyin.js';

const LEVELS = [1, 2, 3, 4, 5, 6];
const SIZE = 30;
const SKILLS = {
  meaning: 'vocabulary', listen: 'listening', reading: 'reading',
  order: 'reading', pinyin: 'vocabulary',
};
const TYPES = Object.keys(SKILLS);
const TONE_MARK = /[\u0300\u0301\u0304\u030c]/gu;
const distinctBy = (items, key) => [...new Map(items.map((item) => [key(item), item])).values()];

function splitSentences(sentences, wordLevels) {
  const pools = Object.fromEntries(LEVELS.map((level) => [level, []]));
  const lexicon = new Set(wordLevels.keys());
  for (const row of sentences) {
    // The same rule as the practice exam: no punctuation, 3…8 known words.
    const sentence = examSentence(row, lexicon);
    if (!sentence) continue;
    // Use the hardest known word, not the same easy sentences at every level.
    const level = Math.max(...sentence.tokens.map((token) => wordLevels.get(token)));
    pools[level].push(sentence);
  }
  return pools;
}

function toneDecoys(reading) {
  const letters = Array.from(reading);
  return letters.flatMap((letter, index) => {
    const base = letter.normalize('NFD').replace(TONE_MARK, '').normalize('NFC');
    if (base === letter) return [];
    return [1, 2, 3, 4].map((tone) => {
      const changed = letters.slice();
      changed[index] = syllableToMarks(`${base}${tone}`);
      return changed.join('');
    }).filter((candidate) => candidate !== reading);
  });
}

function pinyinQuestions(words, rng) {
  // Avoid rows with multiple listed readings. For single characters use other
  // syllables, not possibly valid alternate tones of the same syllable.
  const pool = words.filter(({ pinyin }) => /^[\p{Script=Latin}'’ -]+$/u.test(pinyin));
  return shuffle(pool, rng).slice(0, SIZE).flatMap((word) => {
    const answer = word.pinyin;
    const key = tonelessKey(answer);
    let decoys = word.hanzi.length > 1 ? toneDecoys(answer) : [];
    if (new Set(decoys).size < CHOICE_COUNT - 1) {
      const nearby = pool.filter((entry) => entry.hanzi.length === word.hanzi.length)
        .map((entry) => ({ reading: entry.pinyin, key: tonelessKey(entry.pinyin) }))
        .filter((entry) => entry.key !== key);
      const close = nearby.filter((entry) => entry.key.startsWith(key[0]) || entry.key.endsWith(key.at(-1)));
      const candidates = new Set(close.map((entry) => entry.reading)).size >= CHOICE_COUNT - 1 ? close : nearby;
      decoys = candidates.map((entry) => entry.reading);
    }
    const options = uniqueOptions(answer, decoys, { rng });
    return options.length === CHOICE_COUNT
      ? [{ type: 'pinyin', section: 'pinyin', word, prompt: word.hanzi, options, answer }]
      : [];
  });
}

export function createPlacement({ seed = 1, hskByLevel, sentences = [], playable }) {
  const wordsByLevel = {};
  const wordLevels = new Map();
  const wordsByHanzi = new Map();
  for (const level of LEVELS) {
    const data = hskByLevel?.[level];
    const words = distinctBy((data?.items ?? data ?? []).map(normalizeWord).filter(isWord), (word) => word.hanzi);
    wordsByLevel[level] = words;
    for (const word of words) {
      if (wordLevels.has(word.hanzi)) continue;
      wordLevels.set(word.hanzi, level);
      wordsByHanzi.set(word.hanzi, word);
    }
  }
  const sentencesByLevel = splitSentences(sentences, wordLevels);
  const banks = Object.fromEntries(LEVELS.map((level) => {
    const rng = makeRng(`${seed}:${level}`);
    const words = shuffle(wordsByLevel[level], rng).slice(0, SIZE * 3);
    const levelSentences = distinctBy(distinctBy(sentencesByLevel[level], (s) => s.hanzi), (s) => s.english);
    // Meaning + listening alone fill 30 slots (50% combined). The rest of the
    // bank is optional, so missing sentence data can't stop a real HSK exam.
    const practice = buildExam({ level, words, sentences: levelSentences, size: SIZE * 2, rng, sentenceLexicon: new Set(wordLevels.keys()), playable });
    const questions = distinctBy([...practice.questions, ...pinyinQuestions(words, rng)],
      (q) => `${q.type}:${q.prompt}`);
    if (questions.length < SIZE) throw new RangeError(`Placement: insufficient data for HSK ${level}`);
    return [level, questions.map((question, index) => ({
      ...question,
      ...(question.kind === 'missing' && wordsByHanzi.has(question.answer)
        ? { word: wordsByHanzi.get(question.answer) } : {}),
      id: `${question.type}-${level}-${index}`,
      level,
      skill: SKILLS[question.type],
    }))];
  }));
  return { size: SIZE, banks };
}

// History rows: the store is synced, so another device (or an old version) can
// leave anything here. One bad row used to blank the whole screen (hallazgo 10).
export function normalizeHistory(value) {
  const rows = Array.isArray(value) ? value : [];
  const out = [];
  for (const row of rows) {
    const at = row?.date == null ? NaN : new Date(row.date).getTime();
    const level = Number(row?.level);
    if (!Number.isFinite(at) || !Number.isInteger(level) || level < 0 || level > 6) continue;
    out.push({ date: new Date(at).toISOString(), level });
  }
  return out;
}

export function nextQuestion(exam, answers = []) {
  if (answers.length >= exam.size) return null;
  const last = answers.at(-1);
  const step = last?.outcome === 'correct' ? 1 : last?.outcome === 'wrong' ? -1 : 0;
  const level = Math.min(6, Math.max(1, (last?.question.level ?? 2) + step));
  const seen = new Set(answers.map(({ question }) => question.id));
  const unused = exam.banks[level].filter((question) => !seen.has(question.id));
  const preferred = TYPES[answers.length % TYPES.length];
  return unused.find((question) => question.type === preferred) ?? unused[0];
}

export function recordAnswer(question, response) {
  const outcome = response === null ? 'skip' : gradeAnswer(question, response) ? 'correct' : 'wrong';
  return { question, outcome };
}

const MIN_SAMPLE = 4;
const meetsRate = (correct, total) => correct * 10 >= total * 7;
const breakdown = (keys) => Object.fromEntries(keys.map((key) => [key, { correct: 0, total: 0, skipped: 0 }]));

export function estimateLevel(answers) {
  const byLevel = breakdown(LEVELS);
  const bySkill = breakdown([...new Set(Object.values(SKILLS))]);
  const missedWords = new Map();
  for (const { question, outcome } of answers) {
    for (const bucket of [byLevel[question.level], bySkill[question.skill]]) {
      if (outcome === 'skip') {
        bucket.skipped += 1;
      } else {
        bucket.total += 1;
        if (outcome === 'correct') bucket.correct += 1;
      }
    }
    if (outcome === 'wrong' && question.word) missedWords.set(question.word.id, question.word);
  }
  let level = 0;
  let lower;
  for (const hsk of LEVELS) {
    const bucket = byLevel[hsk];
    if (bucket.total < MIN_SAMPLE) continue;
    if (meetsRate(bucket.correct, bucket.total)
      && (!lower || meetsRate(lower.correct + bucket.correct, lower.total + bucket.total))) {
      level = hsk;
    }
    lower = bucket;
  }
  return { level, byLevel, bySkill, missedWords: [...missedWords.values()] };
}

export function recommendStart({ level, missedWords = [] }, lessonIndexes = {}) {
  const targetLevel = Math.min(6, level + 1);
  for (let hsk = targetLevel; hsk >= 1; hsk -= 1) {
    const lessonId = lessonIndexes[`hsk${hsk}`]?.lessons?.[0]?.id;
    if (lessonId) return { targetLevel, level: hsk, lessonId, missedWords };
  }
  return { targetLevel, level: targetLevel, lessonId: null, missedWords };
}
