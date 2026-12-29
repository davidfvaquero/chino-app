/**
 * exam-language.test.mjs — the placement exam (#/learn/placement) and the
 * practice exam (#/learn/exam) never mix languages.
 *
 * With the app in Spanish every sentence and every meaning option must be
 * Spanish; a word without a Spanish gloss is dropped instead of shown in
 * English. The detector is the same one the shipped Spanish data uses
 * (scripts/check-sentences-es.mjs), so "no English" means the same here as in
 * the data tests.
 *
 * Run with: node --test tests/exam-language.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { englishHits } from '../scripts/check-sentences-es.mjs';
import { createPlacement, nextQuestion, recordAnswer } from '../src/learn/placement-gen.js';
import { buildExam, isSentence, isWord, makeRng, normalizeWord } from '../src/learn/exam-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
const exists = (rel) => existsSync(new URL(`../${rel}`, import.meta.url));
const LEVELS = [1, 2, 3, 4, 5, 6];
const root = (locale, path) => (locale === 'es' ? `public/data/es/${path}` : `public/data/${path}`);

const hskByLevel = (locale) => Object.fromEntries(LEVELS.map((level) => [level, readJson(root(locale, `hsk/${level}.json`))]));
const sentencesOf = (locale) => {
  const index = readJson(root(locale, 'sentences/index.json'));
  return index.shards.flatMap(({ file }) => readJson(root(locale, `sentences/${file}`)));
};
const examSentences = (locale) => {
  const out = [];
  const index = readJson(root(locale, 'readings/hsk1/index.json'));
  for (const item of (Array.isArray(index) ? index : index.readings ?? []).slice(0, 8)) {
    const file = root(locale, `readings/hsk1/${item.id}.json`);
    if (!exists(file)) continue;
    for (const line of readJson(file).lines ?? []) out.push({ hanzi: line.hanzi, pinyin: line.pinyin, english: line.english });
  }
  for (const level of [1, 2, 3]) {
    const lessons = readJson(root(locale, `lessons/hsk${level}/index.json`));
    for (const lesson of (lessons.lessons ?? []).slice(0, 6)) {
      const file = root(locale, `lessons/hsk${level}/${lesson.file}`);
      if (!exists(file)) continue;
      for (const entry of readJson(file).vocabulary ?? []) {
        out.push({ hanzi: entry.example?.hanzi, pinyin: entry.example?.pinyin, english: entry.example?.english });
      }
    }
  }
  return out.filter(isSentence);
};

const isTranslation = (question) => question.type === 'order'
  || (question.type === 'reading' && question.kind === 'meaning');

/** Every option that is a translation (not hanzi, not pinyin) of a question. */
function translationOptions(question) {
  if (isTranslation(question)) return question.options;
  if (question.type === 'meaning') return question.options;
  return [];
}

const NOUN_LOANWORDS = new Set(['rock and roll']); // «and» is part of the Spanish loanword
const assertNoEnglish = (label, text) => {
  if (NOUN_LOANWORDS.has(String(text).trim())) return;
  const hits = englishHits(text);
  assert.equal(hits.length, 0, `${label}: «${text}» parece inglés (${hits.join(', ')})`);
};

// Frequent Spanish function words that are NOT everyday English words. Shared
// words («no», «a», «o», «y», «e», «me», «son», «tan», «pie», «red»…) stay out
// so a correct English gloss never trips the detector.
const SPANISH_WORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'que', 'en', 'es',
  'para', 'con', 'por', 'se', 'su', 'sus', 'al', 'como', 'más', 'pero', 'le', 'les', 'lo',
  'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'esto', 'eso', 'porque',
  'cuando', 'muy', 'sin', 'sobre', 'también', 'hasta', 'hay', 'donde', 'quien', 'quienes',
  'desde', 'todo', 'toda', 'todos', 'todas', 'durante', 'uno', 'ni', 'contra', 'otro',
  'otra', 'otros', 'otras', 'él', 'ella', 'ellos', 'ellas', 'nosotros', 'nosotras', 'yo',
  'tú', 'mi', 'mis', 'tu', 'tus', 'nuestro', 'nuestra', 'nuestros', 'nuestras', 'aquí',
  'allí', 'así', 'cómo', 'qué', 'quién', 'dónde', 'cuándo', 'cuál', 'sí', 'mucho', 'mucha',
  'muchos', 'muchas', 'poco', 'poca', 'bien', 'mal', 'ser', 'estar', 'tener', 'hacer',
  'decir', 'ver', 'dar', 'saber', 'querer', 'poder', 'deber', 'venir', 'comer', 'beber',
  'hablar', 'llamar', 'trabajar', 'vivir',
]);
const spanishHits = (value) => (String(value ?? '').toLowerCase().match(/[a-záéíóúüñ]+/giu) ?? [])
  .filter((word) => SPANISH_WORDS.has(word));

/** One question's visible text must be in the active language only. */
const assertNoMix = (locale, label, value) => {
  if (locale === 'es') {
    assertNoEnglish(label, value);
    return;
  }
  const hits = spanishHits(value);
  assert.equal(hits.length, 0, `${label}: «${value}» parece español (${hits.join(', ')})`);
};

/** Every translation text a question shows, checked in `locale`. */
function assertQuestionLanguage(locale, label, question) {
  for (const option of translationOptions(question)) assertNoMix(locale, `${label} ${question.id}`, option);
  if (question.type === 'order') assertNoMix(locale, `${label} ${question.id} enunciado`, question.prompt);
  if (question.word) assertNoMix(locale, `${label} ${question.id} palabra`, question.word.english);
  if (question.sentence) assertNoMix(locale, `${label} ${question.id} frase`, question.sentence.english);
}

test('las glosas en español no tienen inglés, ni paréntesis técnicos, ni hanzi', () => {
  let words = 0;
  let usable = 0;
  for (const level of [1, 2, 3, 4, 5, 6]) {
    assert.ok(exists(root('es', `hsk/${level}.json`)), `falta public/data/es/hsk/${level}.json`);
    for (const item of hskByLevel('es')[level].items) {
      words += 1;
      const gloss = String(item.english ?? '').trim();
      if (!gloss) continue;
      assertNoEnglish(`hsk${level} ${item.hanzi}`, gloss);
      assert.ok(!/\(mw\b|\bmw for\b/iu.test(gloss), `${item.hanzi}: glosa técnica «${gloss}»`);
      assert.ok(!/\p{Script=Han}/u.test(gloss), `${item.hanzi}: glosa con hanzi «${gloss}»`);
      if (isWord(normalizeWord(item))) usable += 1;
    }
  }
  // Una palabra sin glosa utilizable se descarta del examen: hoy no queda ninguna.
  assert.equal(usable, words, `${words - usable} palabras de HSK 1-6 se quedarían fuera del examen`);
});

test('la opción de significado que ve el usuario es una sola glosa corta', () => {
  for (const level of [1, 2, 3, 4, 5, 6]) {
    for (const item of hskByLevel('es')[level].items) {
      const word = normalizeWord(item);
      if (!isWord(word)) continue;
      assert.ok(!/[;|]/u.test(word.english), `${item.hanzi}: opción con lista «${word.english}»`);
      assert.ok(word.english.split(' ').length <= 5, `${item.hanzi}: opción larga «${word.english}»`);
      assert.ok(!/\([^)]*\)/u.test(word.english), `${item.hanzi}: opción con paréntesis «${word.english}»`);
    }
  }
});

test('el caso 这是假发 sale en español y en inglés', () => {
  const es = sentencesOf('es').find((row) => row.zh === '这是假发。');
  assert.ok(es, 'falta la frase 这是假发。 en public/data/es/sentences');
  assertNoEnglish('这是假发。', es.en);
  assert.match(es.en, /(^|\s)es una peluca\.$/iu);
  assert.equal(sentencesOf('en').find((row) => row.zh === '这是假发。').en, 'This is a wig.');
});

test('el detector de español reconoce texto español', () => {
  assert.deepEqual(spanishHits('Esto es una peluca.'), ['esto', 'es', 'una']);
  assert.deepEqual(spanishHits('This is a wig.'), []);
});

test('el examen de nivel no mezcla idiomas en español ni en inglés', () => {
  let questions = 0;
  for (const locale of ['es', 'en']) {
    const input = { hskByLevel: hskByLevel(locale), sentences: sentencesOf(locale) };
    for (const seed of [1, 7, 'nihao-42', 20261229]) {
      const exam = createPlacement({ ...input, seed });
      const answers = [];
      for (let i = 0; i < exam.size; i += 1) {
        const question = nextQuestion(exam, answers);
        if (!question) break;
        questions += 1;
        assertQuestionLanguage(locale, `${locale} ${seed}`, question);
        answers.push(recordAnswer(question, i % 3 === 0 ? null : i % 2 === 0 ? question.answer : 'mal'));
      }
    }
  }
  assert.ok(questions >= 200, `solo ${questions} preguntas revisadas`);
});

test('el examen de práctica no mezcla idiomas en español ni en inglés', () => {
  let questions = 0;
  for (const locale of ['es', 'en']) {
    // The screen loads every level; a sentence may use any word it loaded.
    const sentenceLexicon = new Set([1, 2, 3].flatMap((level) => hskByLevel(locale)[level].items
      .map(normalizeWord).filter(isWord).map((word) => word.hanzi)));
    for (const level of [1, 2, 3]) {
      const words = hskByLevel(locale)[level].items.map(normalizeWord).filter(isWord);
      assert.ok(words.length > 100, `HSK ${level} (${locale}) necesita palabras con glosa`);
      for (const seed of ['1', 'abc', '20261229']) {
        const exam = buildExam({ level, seed, words, sentences: examSentences(locale), size: 20, rng: makeRng(seed), sentenceLexicon });
        assert.equal(exam.size, 20, `HSK ${level} (${locale}) con semilla ${seed} necesita 20 preguntas`);
        for (const question of exam.questions) {
          questions += 1;
          assertQuestionLanguage(locale, `${locale} HSK ${level} ${seed}`, question);
        }
      }
    }
  }
  assert.ok(questions >= 300, `solo ${questions} preguntas revisadas`);
});

test('度过 (HSK 5) ya no ofrece glosas inglesas técnicas', () => {
  const word = hskByLevel('es')[5].items.find((item) => item.hanzi === '度过');
  assert.ok(word, 'falta 度过 en public/data/es/hsk/5.json');
  assertNoEnglish('度过', word.english);
  assert.match(word.english, /pasar|transcurrir|sobrevivir/iu);
  assert.ok(word.english.split(' ').length <= 5);
});

test('en inglés las opciones tampoco son glosas de diccionario largas', () => {
  for (const level of [1, 2, 3, 4, 5, 6]) {
    for (const item of hskByLevel('en')[level].items) {
      const word = normalizeWord(item);
      if (!isWord(word)) continue;
      assert.ok(!/\(mw\b/iu.test(word.english), `${item.hanzi}: «${word.english}»`);
      assert.ok(word.english.split(' ').length <= 5, `${item.hanzi}: «${word.english}»`);
    }
  }
});
