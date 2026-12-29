/**
 * review3-critical.test.mjs — behavior tests for the REVIEW-3 fixes that used
 * to be protected only by regexes over the source (REVIEW-3 I10): the lesson /
 * Tones finish path (I4).
 *
 * The screens are driven through their real `render()` on the hand-rolled DOM of
 * tests/helpers/fake-dom.mjs. A revert of the fix makes one of these fail.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { registerLocale } from '../src/i18n.js';
import storage from '../src/storage.js';
import { installFakeDom, withClass, byText } from './helpers/fake-dom.mjs';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const LESSON = readJson('../public/data/lessons/hsk1/lesson-01.json');
const TONES = readJson('../public/data/lessons/tones.json');

registerLocale('en', {
  ...readJson('../src/locales/en.json'),
  ...readJson('../src/locales/en.d/learn.json'),
  ...readJson('../src/locales/en.d/tones.json'),
  settings: { pinyin: { on: 'Pinyin on', off: 'Pinyin off', quickState: 'Pinyin: {state}' } },
});

const EN = readJson('../src/locales/en.d/learn.json').learn;
const COMMON = readJson('../src/locales/en.json').common;

/** Lets every pending microtask/timer of the screens settle. */
async function settle(dom, n = 5) {
  for (let i = 0; i < n; i += 1) await dom.tick();
}

async function configureData() {
  const { configure } = await import('../src/data-url.js');
  configure({
    base: new URL('../public/data/', import.meta.url).href,
    fetch: async (url) => ({
      ok: true,
      status: 200,
      json: async () => JSON.parse(readFileSync(fileURLToPath(url), 'utf8')),
    }),
  });
}

/** Clicks the Continue button the feedback box offers after an answer. */
async function clickContinue(container, tick) {
  const box = withClass(container, 'feedback-box')[0];
  withClass(box, 'btn', 'primary')[0].click();
  await tick();
}

/** Plays hsk1-01 through every exercise up to the result screen. */
async function playLessonToResult(container, navigate, tick) {
  await configureData();
  const { render } = await import('../src/learn/lessons.js');
  await render(container, {
    route: { name: 'learn', segments: ['lessons', 'hsk1-01'] },
    navigate: (to) => navigate.push(to),
  });
  withClass(container, 'btn', 'primary')[0].click(); // intro -> vocabulary
  withClass(container, 'btn', 'primary')[0].click(); // vocabulary -> exercises
  for (const exercise of LESSON.exercises) {
    if (exercise.type === 'choose' || exercise.type === 'listen') {
      withClass(container, 'btn', 'option')[0].click();
    } else if (exercise.type === 'match') {
      for (const pair of exercise.pairs) {
        container.descendants().find((n) => n.dataset.hanzi === pair.hanzi).click();
        container.descendants().find((n) => n.dataset.english === pair.english).click();
      }
      byText(container, EN.lessons.check).click();
    } else if (exercise.type === 'order') {
      byText(container, EN.lessons.check).click();
    }
    await tick();
    await clickContinue(container, tick);
  }
}

/** Plays the Tones lesson up to its result screen. */
async function playTonesToResult(container, navigate, tick) {
  await configureData();
  const { render } = await import('../src/learn/tones.js');
  await render(container, { navigate: (to) => navigate.push(to) });
  withClass(container, 'btn', 'primary')[0].click(); // intro -> pinyin
  withClass(container, 'btn', 'primary')[0].click(); // pinyin -> vocabulary
  withClass(container, 'btn', 'primary')[0].click(); // vocabulary -> exercises
  for (let i = 0; i < TONES.exercises.length; i += 1) {
    withClass(container, 'btn', 'option')[0].click();
    await tick();
    await clickContinue(container, tick);
  }
}

// ---------------------------------------------------------------- I4
test('I4: a second click on Finish does not announce the lesson twice', async () => {
  const dom = installFakeDom();
  try {
    const navigate = [];
    const container = new dom.FakeNode('div');
    await playLessonToResult(container, navigate, dom.tick);

    byText(container, EN.lessons.finish).click();
    await dom.tick();
    await dom.tick();
    // The result screen is still mounted (navigate() only records the target):
    // a second click must not fire a second chino:lesson_done.
    const again = byText(container, EN.lessons.finish);
    assert.ok(again, 'the result screen stays mounted after Finish');
    again.click();
    await dom.tick();
    await dom.tick();

    assert.equal(dom.events.filter((e) => e.type === 'chino:lesson_done').length, 1);
  } finally {
    dom.restore();
  }
});

test('I4: a failed save at the lesson result still navigates and announces once', async () => {
  const dom = installFakeDom();
  const realSet = storage.set;
  try {
    const navigate = [];
    const container = new dom.FakeNode('div');
    await playLessonToResult(container, navigate, dom.tick);
    assert.ok(byText(container, EN.lessons.finish), 'the result offers Finish');

    storage.set = async () => { throw new Error('quota exceeded'); };
    byText(container, EN.lessons.finish).click();
    await dom.tick();
    await dom.tick();

    assert.ok(navigate.includes('learn/lessons'), `it navigated away: ${JSON.stringify(navigate)}`);
    assert.equal(dom.events.filter((e) => e.type === 'chino:lesson_done').length, 1);
  } finally {
    storage.set = realSet;
    dom.restore();
  }
});

test('I4: a failed save at the Tones result still navigates and announces once', async () => {
  const dom = installFakeDom();
  const realSet = storage.set;
  try {
    const navigate = [];
    const container = new dom.FakeNode('div');
    await playTonesToResult(container, navigate, dom.tick);

    storage.set = async () => { throw new Error('quota exceeded'); };
    byText(container, EN.lessons.finish).click();
    await dom.tick();
    await dom.tick();

    assert.ok(navigate.includes('learn/lessons'), `it navigated to the lesson list: ${JSON.stringify(navigate)}`);
    assert.equal(dom.events.filter((e) => e.type === 'chino:lesson_done').length, 1);
  } finally {
    storage.set = realSet;
    dom.restore();
  }
});

test('I4: a failed write to the review deck still leaves the lesson result', async () => {
  const dom = installFakeDom();
  const realSet = storage.set;
  try {
    const navigate = [];
    const container = new dom.FakeNode('div');
    await playLessonToResult(container, navigate, dom.tick);
    const review = byText(container, EN.lessons.reviewMissed);
    assert.ok(review, 'the result offers Review what I missed');

    // The deck write fails (quota, closed IndexedDB); the screen must still move on.
    storage.set = async () => { throw new Error('quota exceeded'); };
    review.click();
    await dom.tick();
    await dom.tick();

    assert.ok(navigate.includes('review'), `it navigated away: ${JSON.stringify(navigate)}`);
    assert.equal(dom.events.filter((e) => e.type === 'chino:lesson_done').length, 1);
  } finally {
    storage.set = realSet;
    dom.restore();
  }
});

test('I3: Frases shows the offline message instead of rejecting', async () => {
  const dom = installFakeDom();
  const { configure } = await import('../src/data-url.js');
  const realFetch = globalThis.fetch;
  try {
    configure({ base: 'http://localhost/data/', fetch: async () => { throw new TypeError('Failed to fetch'); } });
    const { render } = await import('../src/learn/sentences.js');
    const container = new dom.FakeNode('div');
    await render(container, { route: { name: 'learn', segments: ['sentences'] } });
    assert.ok(container.textContent.includes(COMMON.offline), `got: ${container.textContent}`);
  } finally {
    configure({ base: null, fetch: realFetch });
    dom.restore();
  }
});
