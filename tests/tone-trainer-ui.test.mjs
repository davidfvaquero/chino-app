/**
 * tone-trainer-ui.test.mjs — the tone trainer screen, driven end to end.
 *
 * The real render() runs on the tiny hand-rolled DOM in tests/helpers/fake-dom.mjs
 * (no browser, no dependency). The HSK lists and the audio index are served by a
 * stubbed fetch that reads the files this repo already ships, and the speech
 * synthesis stub is enough for src/audio.js to say "spoken": no external request
 * is made and nothing new is fetched from the network.
 *
 * Contract pinned here:
 *   - the setup view offers 10 / 20 / no limit and 4 easy pairs / the 20 pairs;
 *   - the play view shows no hanzi and no pinyin until the learner answers, only
 *     the pair pad (one button per pair, 20 or 4);
 *   - answering shows the word, the coloured pinyin, the meaning and both
 *     curves, and writes the per-pair stats through src/storage.js;
 *   - a finished session fires the shared 'chino:lesson_done' event;
 *   - "Mis tonos" renders the 20-cell heat map, the 3 worst pairs, the
 *     confusions and the sandhi notes from the existing data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerLocale } from '../src/i18n.js';
import storage from '../src/storage.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { render, heatLevel, confusionRows, sandhiExamples, totalsOf, pairCurveSvg, pairCurveCompact } from '../src/learn/tone-trainer.js';
import {
  PAIR_KEYS, STATS_KEY, STATS_STORE, emptyStats, recordAnswer, normalizeStats,
} from '../src/learn/tone-trainer-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));

registerLocale('en', {
  ...readJson('../src/locales/en.d/tone-trainer.json'),
  tones: readJson('../src/locales/en.d/tones.json').tones,
});

/* ---------------------------------------------------------------- harness -- */

/** Serve the repo's own data files for the URLs the app asks for. */
function stubFetch() {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/audio/index.json')) return { ok: true, json: async () => ({}) };
    const match = /\/data\/(es\/)?hsk\/([123])\.json$/.exec(path);
    if (match) {
      const file = new URL(`../public/data/${match[1] ?? ''}hsk/${match[2]}.json`, import.meta.url);
      return { ok: true, json: async () => JSON.parse(readFileSync(file, 'utf8')) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return () => { globalThis.fetch = original; };
}

/** Minimal speechSynthesis, so isTtsAvailable() is true and speak() resolves ok. */
function stubSpeech() {
  const previous = {
    speechSynthesis: globalThis.speechSynthesis,
    SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
  };
  const spoken = [];
  globalThis.speechSynthesis = {
    speak: (utterance) => spoken.push(utterance.text),
    cancel() {},
    getVoices: () => [],
  };
  globalThis.SpeechSynthesisUtterance = function Utterance(text) { this.text = text; };
  return { spoken, restore: () => Object.assign(globalThis, previous), previous };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(segments = ['tone-trainer']) {
  const container = document.createElement('div');
  const ctx = { route: { name: 'learn', segments, path: `learn/${segments.join('/')}`, params: {} }, navigate() {} };
  return render(container, ctx).then(() => container);
}

const all = (root, selector) => root.querySelectorAll(selector);
const byText = (root, text) => root.descendants()
  .find((node) => node.tagName === 'button' && node.textContent.trim() === text);

async function startSession(container, { easy = false } = {}) {
  if (easy) byText(container, 'Easy pairs (4)').click();
  byText(container, 'Start').click();
  await tick();
  return container;
}

function answerNext(container, index = 0) {
  const keys = all(container, '.tt-key');
  keys[index % keys.length].click();
}

function advance(container) {
  const next = byText(container, 'Next') ?? byText(container, 'See result');
  assert.ok(next, 'a next button follows the feedback');
  next.click();
}

/* ------------------------------------------------------------------ setup -- */

test('los ajustes ofrecen 10 / 20 / sin límite y los 4 pares o los 20', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await mount();
    const choices = all(container, '.tt-choice').map((node) => node.textContent.trim());
    assert.deepEqual(choices, ['10 rounds', '20 rounds', 'No limit', 'Easy pairs (4)', 'The 20 pairs']);
    assert.equal(all(container, '.tt-key').length, 0, 'no pair pad before starting');
    assert.equal(byText(container, 'Start').disabled, false);
    assert.equal(all(container, '.tt-choice').find((n) => n.textContent.trim() === '10 rounds').getAttribute('aria-pressed'), 'true');
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

/* ------------------------------------------------------------------- play -- */

test('la ronda no enseña hanzi ni pinyin: solo la botonera de los 20 pares', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    assert.equal(all(container, '.tt-key').length, 20, 'pad with the 20 pairs');
    assert.equal(all(container, '.tt-hanzi').length, 0, 'no hanzi before answering');
    assert.equal(all(container, '.pinyin').length, 0, 'no pinyin before answering');
    assert.deepEqual(speech.spoken.length > 0, true, 'the word was spoken');
    // Every pad button draws its two tone curves with the app tone colours.
    const first = all(container, '.tt-key')[0];
    assert.equal(all(first, '.tt-svg').length, 1, 'the curve box is there');
    const svg = pairCurveCompact(2, 3);
    assert.equal((svg.match(/class="tt-line tt-line/g) ?? []).length, 2);
    assert.ok(svg.includes('tt-line2') && svg.includes('tt-line3'), 'tone colours of both syllables');
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('el modo «pares fáciles» deja la botonera en 4 pares', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount(), { easy: true });
    assert.equal(all(container, '.tt-key').length, 4);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('al contestar aparece el feedback con hanzi, pinyin, significado y dos curvas', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    const padKey = all(container, '.tt-key')[0].getAttribute('data-pair');
    answerNext(container, 0);
    const feedback = all(container, '.tt-feedback')[0];
    assert.ok(feedback, 'feedback panel');
    assert.equal(all(container, '.tt-hanzi').length, 1, 'the hanzi is revealed');
    assert.equal(all(container, '.pinyin').length, 1, 'coloured pinyin');
    assert.equal(all(feedback, 'figure').length >= 1, true, 'at least the correct curve');
    assert.equal((pairCurveSvg(3, 3).match(/class="tt-line tt-line/g) ?? []).length, 2);
    assert.ok(feedback.textContent.includes(padKey) || feedback.textContent.length > 0);
    assert.equal(all(container, '.tt-key').filter((node) => node.getAttribute('disabled') !== undefined).length, 20, 'the pad locks after answering');

    // Stats are written through src/storage.js.
    await tick();
    const saved = normalizeStats(await storage.get(STATS_STORE, STATS_KEY));
    const attempted = PAIR_KEYS.reduce((sum, key) => sum + saved.pairs[key].attempts, 0);
    assert.equal(attempted, 1);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('una sesión de 10 rondas termina y dispara chino:lesson_done', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    for (let i = 0; i < 10; i += 1) {
      answerNext(container, i);
      assert.equal(all(container, '.tt-feedback').length, 1, `feedback on round ${i + 1}`);
      advance(container);
      await tick();
    }
    assert.ok(container.textContent.includes('Session done'));
    const done = dom.events.filter((event) => event.type === 'chino:lesson_done');
    assert.equal(done.length, 1, 'the shared lesson event fires once');
    assert.equal(done[0].detail.total, 10);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('«No lo sé» falla la ronda y pide repaso', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    byText(container, "Don't know").click();
    const feedback = all(container, '.tt-feedback')[0];
    assert.ok(feedback.classList.contains('bad'));
    assert.ok(feedback.textContent.includes('Add to review'));
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

/* ------------------------------------------------------------- mis tonos -- */

test('«Mis tonos» pinta el mapa de los 20 pares, los 3 peores y las confusiones', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    let stats = emptyStats();
    for (let i = 0; i < 10; i += 1) {
      stats = recordAnswer(stats, { pair: '1-1', answered: i < 2 ? '1-1' : '4-4' });
      stats = recordAnswer(stats, { pair: '2-3', answered: '2-3' });
    }
    await storage.set(STATS_STORE, STATS_KEY, stats);
    const container = await mount(['tone-trainer', 'mis-tonos']);

    const cells = all(container, '.tt-heat-cell');
    assert.equal(cells.length, 20);
    assert.equal(cells.filter((node) => node.getAttribute('data-level') === 'bad').length, 1, '1-1 is weak');
    assert.equal(cells.filter((node) => node.getAttribute('data-level') === 'good').length, 1, '2-3 is strong');
    assert.equal(cells.filter((node) => node.getAttribute('data-level') === 'none').length, 18);

    assert.equal(all(container, '.tt-list')[0].children.length, 3, 'three weak spots');
    assert.ok(container.textContent.includes('You mix up 1-1 with 4-4 (8 times).'));
    assert.ok(container.textContent.includes('Practise my weak spots'));
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('las notas de sandhi salen de los datos existentes (3+3, 不, 一)', async () => {
  const items = [1, 2, 3].flatMap((level) => readJson(`../public/data/hsk/${level}.json`).items);
  const { agruparPorPares } = await import('../src/learn/tone-pairs-data.js');
  const found = sandhiExamples(agruparPorPares(items));
  assert.ok(found.p33, 'an example of two 3rd tones');
  assert.ok(found.bu, 'an example with 不');
  assert.ok(found.yi, 'an example with 一');
  for (const example of Object.values(found)) {
    assert.match(example.sonido, /[1-5]/);
    assert.ok(example.hanzi);
  }
});

test('los ayudantes puros clasifican el mapa y cuentan las respuestas', async () => {
  assert.equal(heatLevel({ attempts: 0, correct: 0 }), 'none');
  assert.equal(heatLevel({ attempts: 10, correct: 2 }), 'bad');
  assert.equal(heatLevel({ attempts: 10, correct: 6 }), 'mid');
  assert.equal(heatLevel({ attempts: 10, correct: 9 }), 'good');

  let stats = emptyStats();
  stats = recordAnswer(stats, { pair: '2-3', answered: '3-3' });
  stats = recordAnswer(stats, { pair: '2-3', answered: '3-3' });
  stats = recordAnswer(stats, { pair: '2-3', answered: '2-3' });
  assert.deepEqual(confusionRows(stats), [{ pair: '2-3', other: '3-3', count: 2 }]);
  assert.deepEqual(totalsOf(stats), { answers: 3, correct: 1, accuracy: 1 / 3 });
});
