/**
 * option-order.test.mjs — the option shuffle of the lesson exercises and the
 * data check for the position of the right answer.
 *
 * The findings it protects (docs/REVIEW-app-chino.md, apartado 4):
 *   - the key was the first option in 226 of 270 questions, because the screen
 *     painted `exercise.options` as declared;
 *   - nothing counted that, so a new lesson could be born with the key first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CHOICE_TYPES,
  displayOptions,
  hashSeed,
  isRelativeOption,
  keyPositionReport,
  keyPositions,
  optionSeed,
  placeAnswer,
  spreadLessonKeys,
} from '../src/learn/option-order.js';
import { gradeExercise } from '../src/learn/exercises.js';
import { lessonFiles, replaceOptionLists, spreadLists } from '../scripts/spread-lesson-keys.mjs';
import { loadLesson } from '../src/learn/lessons.js';

const ROOT = new URL('..', import.meta.url);
const readJson = async (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
const opts = { base: new URL('../public/data/lessons/', import.meta.url), fetchJson: readJson };

/** Every committed lesson of both trees (English + Spanish). */
const LESSONS = lessonFiles(fileURLToPath(ROOT)).map((file) => JSON.parse(readFileSync(file, 'utf8')));

/** Every choice question of those lessons, tagged with its lesson. */
const QUESTIONS = LESSONS.flatMap((lesson) =>
  (lesson.exercises ?? [])
    .filter((exercise) => CHOICE_TYPES.includes(exercise?.type) && Array.isArray(exercise.options))
    .map((exercise, index) => ({ lesson, exercise, index })),
);

const positionOf = (options, answer) => options.indexOf(answer);

/* ------------------------------------------------------------- shuffle -- */

test('displayOptions keeps the same options and the answer exactly once', () => {
  for (const { exercise } of QUESTIONS) {
    const shown = displayOptions(exercise, optionSeed('sample', 0, 1));
    assert.equal(shown.length, exercise.options.length, `same count for "${exercise.prompt}"`);
    assert.deepEqual([...shown].sort(), [...exercise.options].sort(), `same options for "${exercise.prompt}"`);
    assert.equal(shown.filter((value) => value === exercise.answer).length, 1, `one answer for "${exercise.prompt}"`);
  }
});

test('the right answer stays right after the shuffle (every committed question)', () => {
  for (const { lesson, exercise, index } of QUESTIONS) {
    const shown = displayOptions(exercise, optionSeed(lesson.id, index, 1));
    for (const clicked of shown) {
      const result = gradeExercise(exercise, clicked);
      assert.equal(
        result.correct,
        clicked === exercise.answer,
        `${exercise.type} "${exercise.prompt}": clicking "${clicked}" graded ${result.correct}`,
      );
    }
    assert.equal(gradeExercise(exercise, exercise.answer).correct, true);
  }
});

test('1000 attempts spread the key evenly over 4 positions', () => {
  const exercise = {
    type: 'choose',
    prompt: 'synthetic',
    options: ['一', '二', '三', '四'],
    answer: '二',
  };
  const counts = [0, 0, 0, 0];
  for (let attempt = 1; attempt <= 1000; attempt += 1) {
    counts[positionOf(displayOptions(exercise, optionSeed('hsk9-99', 0, attempt)), exercise.answer)] += 1;
  }
  const shares = counts.map((count) => count / 1000);
  for (const share of shares) {
    assert.ok(share > 0.18 && share < 0.32, `each position ~25 % of 1000, got ${counts.join('/')}`);
  }
  const spread = Math.max(...shares) - Math.min(...shares);
  assert.ok(spread < 0.1, `positions within 10 points of each other, got ${counts.join('/')}`);
});

test('a seed reproduces the order and the next attempt moves the answer', () => {
  const exercise = { type: 'choose', prompt: 'x', options: ['a', 'b', 'c', 'd'], answer: 'a' };
  assert.deepEqual(displayOptions(exercise, 'seed-7'), displayOptions(exercise, 'seed-7'), 'same seed, same order');

  const positions = new Set();
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    positions.add(positionOf(displayOptions(exercise, optionSeed('lesson', 3, attempt)), 'a'));
  }
  assert.ok(positions.size >= 3, `the answer visits most positions over 12 attempts, saw ${[...positions].join(',')}`);
});

test('relational options are never shuffled', () => {
  for (const value of ['both are correct', 'All of the above', 'ambas son correctas', 'las dos anteriores', 'todas las anteriores', 'none of the above']) {
    assert.equal(isRelativeOption(value), true, `"${value}" is relational`);
  }
  const exercise = {
    type: 'choose',
    prompt: "Which means 'the 20th'?",
    options: ['二十日', '二十号', 'both are correct'],
    answer: 'both are correct',
  };
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    assert.deepEqual(displayOptions(exercise, optionSeed('lesson', 0, attempt)), exercise.options);
  }
  // The committed lesson that has one keeps it in place too.
  const practical = LESSONS.find((lesson) => lesson.id === 'practical-03');
  const relative = (practical?.exercises ?? []).find((item) => (item.options ?? []).some(isRelativeOption));
  assert.ok(relative, 'practical-03 keeps its "ambas son correctas" question');
  assert.deepEqual(displayOptions(relative, 'any'), relative.options);
});

test('grading works for every exercise type of a real lesson', async () => {
  const lesson = await loadLesson('hsk1', 'hsk1-01', opts);
  for (const exercise of lesson.exercises) {
    if (CHOICE_TYPES.includes(exercise.type)) {
      const shown = displayOptions(exercise, optionSeed(lesson.id, 0, 2));
      for (const option of shown) assert.equal(gradeExercise(exercise, option).correct, option === exercise.answer);
    } else if (exercise.type === 'order') {
      assert.equal(gradeExercise(exercise, exercise.answer.split('')).correct, true);
      assert.equal(gradeExercise(exercise, exercise.answer.split('').reverse()).correct, false);
    } else {
      const right = Object.fromEntries(exercise.pairs.map((pair) => [pair.hanzi, pair.english]));
      assert.equal(gradeExercise(exercise, right).correct, true);
      const [first, second] = exercise.pairs;
      assert.ok(exercise.pairs.length >= 2 && first.english !== second.english, 'match exercise has two distinct pairs');
      const wrong = { ...right, [first.hanzi]: second.english, [second.hanzi]: first.english };
      assert.equal(gradeExercise(exercise, wrong).correct, false);
    }
  }
});

/* ----------------------------------------------------------- data check -- */

test('the committed lessons keep the key under 40 % per position', () => {
  const report = keyPositionReport(LESSONS, { threshold: 0.4 });
  assert.deepEqual(report.warnings, [], `positions over 40 %: ${JSON.stringify(report.warnings)}`);
  assert.ok(report.total >= 270, `the data set has the questions: ${report.total}`);
  for (const position of report.counts) {
    assert.ok(position / report.total < 0.4, `overall position under 40 %: ${report.counts.join('/')}`);
  }
  // An old-style lesson (key always first) is caught.
  const bad = {
    id: 'bad-01',
    exercises: Array.from({ length: 5 }, (_, i) => ({ type: 'choose', prompt: `q${i}`, options: ['右', '左', '中'], answer: '右' })),
  };
  assert.equal(keyPositions(bad).counts[0], 5);
  assert.equal(keyPositionReport([bad]).warnings.filter((warning) => warning.lessonId !== 'all').length, 1);
});

test('spreadLessonKeys is deterministic and idempotent', () => {
  for (const lesson of LESSONS) {
    const once = spreadLessonKeys(lesson);
    const twice = spreadLessonKeys(once);
    assert.deepEqual(twice, once, `${lesson.id}: spreading twice changes nothing`);
    for (const [index, exercise] of (lesson.exercises ?? []).entries()) {
      if (!Array.isArray(exercise.options)) continue;
      const spread = once.exercises[index];
      assert.deepEqual([...spread.options].sort(), [...exercise.options].sort(), `${lesson.id}#${index}: same options`);
      assert.equal(spread.answer, exercise.answer, `${lesson.id}#${index}: the answer is untouched`);
    }
  }
});

test('the committed data is already spread (script reproducible, no pending work)', () => {
  for (const lesson of LESSONS) {
    assert.deepEqual(spreadLessonKeys(lesson), lesson, `${lesson.id}: data already spread — run node scripts/spread-lesson-keys.mjs`);
  }
});

test('replaceOptionLists rewrites only the option arrays and keeps the layout', () => {
  const text = [
    '{',
    '  "exercises": [',
    '    { "type": "choose", "prompt": "a", "options": ["x", "y", "z"], "answer": "z" },',
    '    {',
    '      "type": "choose",',
    '      "prompt": "b",',
    '      "options": [',
    '        "one",',
    '        "two",',
    '        "three"',
    '      ],',
    '      "answer": "one"',
    '    }',
    '  ]',
    '}',
  ].join('\n');
  const out = replaceOptionLists(text, [['z', 'x', 'y'], ['two', 'three', 'one']]);
  const parsed = JSON.parse(out);
  assert.deepEqual(parsed.exercises[0].options, ['z', 'x', 'y']);
  assert.deepEqual(parsed.exercises[1].options, ['two', 'three', 'one']);
  assert.ok(out.includes('        "two",'), 'the multi-line array stays multi-line with the same indent');
  assert.ok(out.includes('        "one"\n      ],'), 'the closing bracket keeps its indent');
  assert.equal(out.replace(/"options": \[[^\n]*\]/g, '').length, text.replace(/"options": \[[^\n]*\]/g, '').length);
});

test('spreadLists reports the same order as the lesson data', () => {
  const lesson = LESSONS.find((item) => item.id === 'hsk1-01');
  const lists = spreadLists(lesson);
  const parsed = JSON.parse(readFileSync(lessonFiles(fileURLToPath(ROOT)).find((file) => file.endsWith('/lessons/hsk1/lesson-01.json')), 'utf8'));
  assert.deepEqual(
    lists,
    parsed.exercises.filter((exercise) => Array.isArray(exercise.options)).map((exercise) => exercise.options),
  );
  assert.equal(placeAnswer(['a', 'b', 'c'], 'a', 2).join(''), 'bca');
  assert.equal(hashSeed('hsk1-01'), hashSeed('hsk1-01'));
  assert.notEqual(hashSeed('hsk1-01'), hashSeed('hsk1-02'));
});
