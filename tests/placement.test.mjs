import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as placement from '../src/learn/placement-gen.js';

const data = (path) => JSON.parse(readFileSync(new URL(`../public/data/${path}.json`, import.meta.url)));
const levels = [1, 2, 3, 4, 5, 6];
const hskByLevel = Object.fromEntries(levels.map((level) => [level, data(`hsk/${level}`)]));
const sentences = data('sentences/index').shards.flatMap(({ file }) => data(`sentences/${file.slice(0, -5)}`));
const input = { hskByLevel, sentences, seed: 'nihao-42' };

function run(exam, respond) {
  const answers = [];
  for (let i = 0; i <= 35; i += 1) {
    const question = placement.nextQuestion(exam, answers);
    if (!question) return answers;
    answers.push(placement.recordAnswer(question, respond(question, i)));
  }
  assert.fail('El examen no termina');
}

test('la semilla y las mismas respuestas reproducen el recorrido exacto', () => {
  const respond = (q, i) => (i % 3 === 0 ? '✗' : q.answer);
  const first = run(placement.createPlacement(input), respond);
  assert.deepEqual(run(placement.createPlacement({ ...input }), respond), first);
  assert.notDeepEqual(run(placement.createPlacement({ ...input, seed: 'nihao-43' }), respond), first);
});

test('empieza en 2, sube, baja y mantiene el nivel al saltar', () => {
  const answers = run(placement.createPlacement(input), (q, i) => [q.answer, null, '✗', '✗'][i % 4]);
  assert.deepEqual(answers.slice(0, 5).map(({ question }) => question.level), [2, 3, 3, 2, 1]);
  assert.equal(answers[1].outcome, 'skip');
});

test('el examen acaba entre 25 y 35 preguntas sin salir de HSK 1–6', () => {
  const exam = placement.createPlacement(input);
  for (const [respond, expected] of [[() => '✗', 1], [(q) => q.answer, 6], [() => null, 2]]) {
    const answers = run(exam, respond);
    assert.equal(answers.length, exam.size);
    assert.ok(answers.length >= 25 && answers.length <= 35);
    assert.ok(answers.every(({ question }) => levels.includes(question.level)));
    assert.equal(answers.at(-1).question.level, expected);
    assert.equal(new Set(answers.map(({ question }) => question.id)).size, exam.size);
    assert.equal(new Set(answers.map(({ question }) => `${question.type}:${question.prompt}`)).size, exam.size);
  }
});

test('reutiliza los cuatro tipos y da las tres habilidades en todos los HSK', () => {
  const exam = placement.createPlacement(input);
  for (const level of levels) {
    const answers = run(exam, (q) => q.level === level ? null : q.level < level ? q.answer : '✗');
    const questions = answers.map(({ question }) => question).filter((q) => q.level === level);
    assert.deepEqual(new Set(questions.map((q) => q.type)), new Set(['meaning', 'listen', 'reading', 'order', 'pinyin']));
    assert.deepEqual(new Set(questions.map((q) => q.skill)), new Set(['vocabulary', 'listening', 'reading']));
  }
});

test('hanzi → pinyin usa cuatro lecturas distintas, una sola correcta', () => {
  const exam = placement.createPlacement(input);
  for (const level of levels) {
    const answers = run(exam, (q) => q.level === level ? null : q.level < level ? q.answer : '✗');
    for (const { question: q } of answers.filter(({ question }) => question.type === 'pinyin')) {
      assert.equal(q.prompt, q.word.hanzi);
      assert.equal(q.answer, q.word.pinyin);
      assert.equal(q.skill, 'vocabulary');
      assert.equal(new Set(q.options).size, 4);
      assert.ok(q.options.every((option) => /^[\p{Script=Latin}'’ -]+$/u.test(option)));
      assert.equal(q.options.filter((option) => placement.recordAnswer(q, option).outcome === 'correct').length, 1);
    }
  }
});

test('gradeAnswer compartido acepta los tokens de una frase ordenada', () => {
  const q = { type: 'order', answer: '你好', tokens: ['你', '好'] };
  assert.equal(placement.recordAnswer(q, q.tokens).outcome, 'correct');
  assert.equal(placement.recordAnswer(q, ['好', '你']).outcome, 'wrong');
});

test('también termina con las listas HSK solas', () => {
  const exam = placement.createPlacement({ hskByLevel });
  const answers = run(exam, () => null);
  assert.equal(answers.length, exam.size);
  assert.ok(answers.every(({ question }) => !question.sentence));
});

for (const expected of [0, ...levels]) {
  test(`estima exactamente ${expected ? `HSK ${expected}` : 'pre-HSK 1'} en un examen completo`, () => {
    const exam = placement.createPlacement(input);
    const answers = run(exam, (q) => q.level <= expected ? q.answer : '✗');
    assert.equal(placement.estimateLevel(answers).level, expected);
  });
}

const sample = (level, correct, total) => Array.from({ length: total }, (_, i) => ({
  question: { level, skill: 'vocabulary' }, outcome: i < correct ? 'correct' : 'wrong',
}));

test('exige cuatro respuestas puntuables y al menos el 70 %', () => {
  assert.equal(placement.estimateLevel(sample(2, 3, 3)).level, 0);
  assert.equal(placement.estimateLevel(sample(2, 2, 4)).level, 0);
  assert.equal(placement.estimateLevel(sample(2, 3, 4)).level, 2);
  assert.equal(placement.estimateLevel(sample(2, 7, 10)).level, 2);
});

test('suaviza un resultado alto aislado con la evidencia inferior suficiente', () => {
  const upper = sample(4, 4, 4);
  assert.equal(placement.estimateLevel([...sample(3, 1, 4), ...upper]).level, 0);
  assert.equal(placement.estimateLevel([...sample(3, 2, 4), ...upper]).level, 4);
  assert.equal(placement.estimateLevel([...sample(3, 0, 3), ...upper]).level, 4);
});

test('desglosa los saltos aparte y deduplica las palabras falladas', () => {
  const word = { id: '词|cí', hanzi: '词', pinyin: 'cí', english: 'word' };
  const at = (outcome, skill) => ({ question: { level: 2, skill, word }, outcome });
  const answers = [...sample(2, 3, 3), at('wrong', 'listening'), at('wrong', 'reading'), at('skip', 'reading')];
  const { byLevel, bySkill, missedWords } = placement.estimateLevel(answers);
  assert.deepEqual(byLevel[2], { correct: 3, total: 5, skipped: 1 });
  assert.deepEqual(byLevel[1], { correct: 0, total: 0, skipped: 0 });
  assert.deepEqual(bySkill, {
    vocabulary: { correct: 3, total: 3, skipped: 0 },
    listening: { correct: 0, total: 1, skipped: 0 },
    reading: { correct: 0, total: 1, skipped: 1 },
  });
  assert.deepEqual(missedWords, [word]);
  const onlySkip = placement.estimateLevel([at('skip', 'listening')]);
  assert.equal(onlySkip.level, 0);
  assert.deepEqual(onlySkip.missedWords, []);
  assert.equal(placement.estimateLevel([...sample(2, 3, 4), at('skip', 'reading')]).level, 2);
});

test('recomienda una lección real y conserva las palabras para repaso', () => {
  const lessonIndexes = Object.fromEntries([1, 2, 3, 4].map((n) => [`hsk${n}`, data(`lessons/hsk${n}/index`)]));
  const missedWords = [{ id: '词|cí' }];
  const recommend = (level, indexes = lessonIndexes) => placement.recommendStart({ level, missedWords }, indexes);
  assert.deepEqual(recommend(0), { targetLevel: 1, level: 1, lessonId: 'hsk1-01', missedWords });
  assert.deepEqual(recommend(2), { targetLevel: 3, level: 3, lessonId: 'hsk3-01', missedWords });
  assert.deepEqual(recommend(6), { targetLevel: 6, level: 4, lessonId: 'hsk4-01', missedWords });
  assert.deepEqual(recommend(4, {}), { targetLevel: 5, level: 5, lessonId: null, missedWords });
});
