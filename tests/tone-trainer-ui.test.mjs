/**
 * tone-trainer-ui.test.mjs — the tone trainer screen, driven end to end.
 *
 * The real render() runs on the tiny hand-rolled DOM in tests/helpers/fake-dom.mjs
 * (no browser, no dependency). The HSK list and the audio index are served by a
 * stubbed fetch with a fixed set of words, so the test knows every answer; the
 * speech synthesis stub is enough for src/audio.js to say "spoken". No external
 * request is made.
 *
 * Contract pinned here:
 *   - the setup view offers 10 / 20 / no limit and the two game modes;
 *   - "with hanzi" shows the hanzi, the meaning and the toneless pinyin, one
 *     tone column per syllable (4 buttons, + neutral from the 2nd syllable);
 *   - picking one tone per column grades at once: green/red buttons, the
 *     coloured pinyin, the hanzi and the meaning;
 *   - "ear only" hides hanzi and pinyin until the answer;
 *   - a finished session fires the shared 'chino:lesson_done' event;
 *   - "Mis tonos" renders the 20-pair heat map, the 5 tones, the 4 positions
 *     and the tone confusions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerLocale } from '../src/i18n.js';
import { resetCache } from '../src/data-url.js';
import { resetAudioCache } from '../src/audio.js';
import storage from '../src/storage.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import {
  render, heatLevel, confusionRows, sandhiExamples, toneCurveSvg,
} from '../src/learn/tone-trainer.js';
import {
  PAIR_KEYS, STATS_KEY, STATS_STORE, emptyStats, recordRound, normalizeStats, pairTotals,
  wordSyllables, buildPool, roundOfWord,
} from '../src/learn/tone-trainer-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));

registerLocale('en', {
  ...readJson('../src/locales/en.d/tone-trainer.json'),
  tones: readJson('../src/locales/en.d/tones.json').tones,
});

/* --------------------------------------------------------------- fixtures -- */

/** A fixed HSK-1 list: every word has its own toneless pinyin. */
const WORDS = [
  { hanzi: '爱', pinyin: 'ài', pinyinNumeric: 'ai4', english: 'love' },
  { hanzi: '八', pinyin: 'bā', pinyinNumeric: 'ba1', english: 'eight' },
  { hanzi: '菜', pinyin: 'cài', pinyinNumeric: 'cai4', english: 'dish' },
  { hanzi: '茶', pinyin: 'chá', pinyinNumeric: 'cha2', english: 'tea' },
  { hanzi: '吃', pinyin: 'chī', pinyinNumeric: 'chi1', english: 'eat' },
  { hanzi: '大', pinyin: 'dà', pinyinNumeric: 'da4', english: 'big' },
  { hanzi: '二', pinyin: 'èr', pinyinNumeric: 'er4', english: 'two' },
  { hanzi: '饭', pinyin: 'fàn', pinyinNumeric: 'fan4', english: 'rice' },
  { hanzi: '好', pinyin: 'hǎo', pinyinNumeric: 'hao3', english: 'good' },
  { hanzi: '九', pinyin: 'jiǔ', pinyinNumeric: 'jiu3', english: 'nine' },
  { hanzi: '冷', pinyin: 'lěng', pinyinNumeric: 'leng3', english: 'cold' },
  { hanzi: '六', pinyin: 'liù', pinyinNumeric: 'liu4', english: 'six' },
  { hanzi: '妈妈', pinyin: 'māma', pinyinNumeric: 'ma1ma5', english: 'mum' },
  { hanzi: '咖啡', pinyin: 'kāfēi', pinyinNumeric: 'ka1fei1', english: 'coffee' },
  { hanzi: '北京', pinyin: 'Běijīng', pinyinNumeric: 'Bei3jing1', english: 'Beijing' },
  { hanzi: '一起', pinyin: 'yìqǐ', pinyinNumeric: 'yi4qi3', english: 'together' },
  { hanzi: '谢谢', pinyin: 'xièxie', pinyinNumeric: 'xie4xie5', english: 'thanks' },
  { hanzi: '公共汽车', pinyin: 'gōnggòng qìchē', pinyinNumeric: 'gong1gong4 qi4che1', english: 'bus' },
];

const ONE_SYLLABLE = WORDS.filter((word) => [...word.hanzi].length === 1);

/** toneless pinyin -> the tones the drill expects. */
const answers = new Map(WORDS.map((word) => {
  const syllables = wordSyllables(word);
  return [syllables.map((syllable) => syllable.text).join(' '), syllables.map((syllable) => syllable.tone)];
}));

/* ---------------------------------------------------------------- harness -- */

/** Serve the fixture list as the HSK-1 file and an empty audio index. */
function stubFetch(items = WORDS) {
  // data-url.js caches JSON per session: a new fixture needs a clean cache.
  resetCache();
  resetAudioCache();
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/audio/index.json')) return { ok: true, json: async () => ({}) };
    const match = /\/data\/(es\/)?hsk\/([1-6])\.json$/.exec(path);
    if (match) {
      if (match[1] || match[2] !== '1') return { ok: true, json: async () => ({ items: [] }) };
      return { ok: true, json: async () => ({ items }) };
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

async function startSession(container, { mode } = {}) {
  if (mode) byText(container, mode).click();
  byText(container, 'Start').click();
  await tick();
  return container;
}

/** The tones of the word on screen (from its toneless pinyin). */
function currentTones(container) {
  const pinyin = container.querySelector('.tt-toneless');
  assert.ok(pinyin, 'the hanzi mode shows the toneless pinyin');
  const tones = answers.get(pinyin.textContent.trim());
  assert.ok(tones, `unknown word: ${pinyin.textContent}`);
  return tones;
}

/** Clicks one tone per column; the last click grades the round. */
function pick(container, tones) {
  for (let i = 0; i < tones.length; i += 1) {
    const column = container.querySelectorAll('.tt-col')[i];
    assert.ok(column, `column ${i + 1}`);
    const button = all(column, '.tt-tone').find((node) => node.dataset.tone === String(tones[i]));
    assert.ok(button, `tone ${tones[i]} in column ${i + 1}`);
    button.click();
  }
}

function next(container) {
  const button = byText(container, 'Next') ?? byText(container, 'See result');
  assert.ok(button, 'a next button follows the feedback');
  button.click();
}

/* ------------------------------------------------------------------ setup -- */

test('los ajustes ofrecen 10 / 20 / sin límite y los dos modos de juego', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await mount();
    const choices = all(container, '.tt-choice').map((node) => node.textContent.trim());
    assert.deepEqual(choices, ['10 rounds', '20 rounds', 'No limit', 'With hanzi', 'Ear only']);
    assert.equal(all(container, '.tt-tone').length, 0, 'no tone buttons before starting');
    assert.equal(byText(container, 'Start').disabled, false);
    assert.equal(all(container, '.tt-choice').find((n) => n.textContent.trim() === '10 rounds').getAttribute('aria-pressed'), 'true');
    assert.equal(all(container, '.tt-choice').find((n) => n.textContent.trim() === 'With hanzi').getAttribute('aria-pressed'), 'true');
    assert.ok(container.textContent.includes('dictionary tone'), 'the dictionary-tone note is on screen');
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

/* ------------------------------------------------------------------- play -- */

test('con hanzi: una columna por sílaba, 4 tonos arriba y 5 desde la segunda', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    assert.equal(all(container, '.tt-hanzi').length, 1, 'the hanzi is on screen');
    assert.equal(all(container, '.tt-toneless').length, 1, 'the toneless pinyin is on screen');
    assert.equal(all(container, '.pinyin').length, 0, 'no toned pinyin before answering');
    assert.ok(speech.spoken.length > 0, 'the word was spoken');
    const tones = currentTones(container);
    const columns = all(container, '.tt-col');
    assert.equal(columns.length, tones.length, 'one column per syllable');
    assert.equal(all(columns[0], '.tt-tone').length, 4, 'first column: 1-4');
    if (columns.length > 1) {
      assert.equal(all(columns[1], '.tt-tone').length, 5, 'second column: 1-4 + neutral');
      assert.equal(all(columns.at(-1), '.tt-tone').at(-1).dataset.tone, '0');
    }
    // Each button carries a small tone curve and the syllable with its tone.
    const first = all(columns[0], '.tt-tone')[0];
    assert.equal(all(first, '.tt-svg').length, 1);
    assert.match(first.textContent, /[āáǎàēéěèīíǐìōóǒòūúǔù]/);
    assert.equal((toneCurveSvg(2).match(/class="tt-line tt-line/g) ?? []).length, 1);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('una palabra de una sílaba deja una sola columna de 4 botones', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch(ONE_SYLLABLE);
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    assert.equal(all(container, '.tt-col').length, 1);
    assert.equal(all(container, '.tt-tone').length, 4);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('al acertar todas las sílabas se pinta en verde y sale el pinyin, el hanzi y el significado', async () => {
  const dom = installFakeDom();
  // Only multi-syllable words: the pair map needs two syllables.
  const restoreFetch = stubFetch(WORDS.filter((word) => [...word.hanzi].length >= 2));
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    const tones = currentTones(container);
    pick(container, tones);
    const feedback = all(container, '.tt-feedback')[0];
    assert.ok(feedback, 'feedback panel');
    assert.ok(feedback.classList.contains('ok'), 'green panel');
    assert.equal(all(feedback, '.tt-syl.ok').length, tones.length, 'every syllable green');
    assert.equal(all(feedback, '.tt-toneless').length, 0);
    assert.equal(all(feedback, '.pinyin').length, 1, 'coloured pinyin');
    assert.equal(all(feedback, '.tt-hanzi').length, 1);
    assert.equal(all(container, '.tt-tone.bad').length, 0);
    assert.ok(container.textContent.includes('All right!'));
    // The pad locks after answering.
    assert.ok(all(container, '.tt-tone').every((node) => node.getAttribute('disabled') !== undefined));

    await tick();
    const saved = normalizeStats(await storage.get(STATS_STORE, STATS_KEY));
    const attempts = PAIR_KEYS.reduce((sum, key) => sum + saved.pairs[key].attempts, 0);
    assert.ok(attempts >= 1, 'the pair stats were saved');
    assert.ok(Object.values(saved.positions).some((entry) => entry.attempts > 0), 'the position stats were saved');
    assert.ok(Object.values(saved.tones).some((entry) => entry.attempts > 0), 'the tone stats were saved');
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('al fallar una sílaba se marca en rojo, en verde la buena y se enseña la respuesta', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    const tones = currentTones(container);
    const wrong = tones.map((tone) => (tone >= 4 ? 1 : tone + 1));
    pick(container, wrong);
    const feedback = all(container, '.tt-feedback')[0];
    assert.ok(feedback.classList.contains('bad'));
    assert.ok(container.textContent.includes('Almost. Look at the right answer.'));
    assert.equal(all(feedback, '.tt-syl.ok').length + all(feedback, '.tt-syl.bad').length, tones.length);
    assert.ok(all(feedback, '.tt-syl.bad').length >= 1, 'at least one red syllable');
    assert.ok(all(container, '.tt-tone.ok').length >= 1, 'the right tone stays visible');
    assert.equal(all(container, '.pinyin').length, 1, 'the answer pinyin is revealed');

    await tick();
    const saved = normalizeStats(await storage.get(STATS_STORE, STATS_KEY));
    assert.ok(Object.keys(saved.confusions).length >= 1, 'the tone confusion is recorded');
    assert.ok(Object.values(saved.tones).some((entry) => entry.attempts > entry.correct), 'a wrong tone was counted');
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('el modo «solo oído» esconde hanzi y pinyin hasta contestar', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount(), { mode: 'Ear only' });
    assert.equal(all(container, '.tt-hanzi').length, 0, 'no hanzi');
    assert.equal(all(container, '.tt-toneless').length, 0, 'no pinyin');
    assert.equal(all(container, '.tt-gloss').length, 0, 'no meaning');
    const columns = all(container, '.tt-col');
    assert.ok(columns.length >= 1);
    assert.equal(all(columns[0], '.tt-tone').length, 4);
    // The buttons name the tone, not the syllable.
    assert.equal(all(columns[0], '.tt-tone')[0].textContent.trim().startsWith('1st'), true);
    for (const column of columns) all(column, '.tt-tone')[0].click();
    assert.equal(all(container, '.tt-feedback').length, 1, 'answered');
    assert.equal(all(container, '.tt-hanzi').length, 1, 'the hanzi is revealed');
    assert.equal(all(container, '.pinyin').length, 1);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('el crédito del audio está al pie de la tarjeta en los dos modos, antes y después de contestar', async () => {
  for (const mode of ['With hanzi', 'Ear only']) {
    const dom = installFakeDom();
    const restoreFetch = stubFetch();
    const speech = stubSpeech();
    try {
      const container = await startSession(await mount(), { mode });
      const credit = () => {
        const node = container.querySelector('.tt-credit');
        assert.ok(node, `credit line (${mode})`);
        assert.ok(node.textContent.includes('Azure AI Speech'), `names the audio source (${mode})`);
        const link = node.descendants().find((child) => child.tagName === 'a');
        assert.ok(link, `credit link (${mode})`);
        assert.equal(link.getAttribute('href'), 'CREDITS.md');
        assert.equal(link.textContent.trim(), 'View credits');
        return node;
      };
      credit();
      assert.ok(all(container, '.tt-tone').length > 0, 'still on the game screen');
      for (const column of all(container, '.tt-col')) all(column, '.tt-tone')[0].click();
      assert.equal(all(container, '.tt-feedback').length, 1, 'answered');
      credit();
    } finally {
      speech.restore();
      restoreFetch();
      dom.restore();
    }
  }
});

test('los botones de la ronda y el crédito fijan min-height >= 48 px', async () => {
  // The design system sets .btn.sm to 44 px; the round actions must be taller.
  const source = readFileSync(new URL('../src/learn/tone-trainer.js', import.meta.url), 'utf8');
  const rule = source.match(/([^{}]*\.tt-feedback \.btn[^{}]*)\{([^}]*)\}/s);
  assert.ok(rule, 'a rule styles the round buttons');
  assert.ok(rule[1].includes('.tt-credit .btn'), 'the credit link is covered too');
  const height = Number(rule[2].match(/min-height:\s*(\d+)px/)?.[1]);
  assert.ok(height >= 48, `round buttons are >= 48 px, got ${height}`);

  // And the rendered nodes carry the class the selector needs.
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    for (const column of all(container, '.tt-col')) all(column, '.tt-tone')[0].click();
    const feedback = all(container, '.tt-feedback')[0];
    const add = all(feedback, '.btn').find((node) => node.tagName === 'button');
    assert.ok(add, 'the add-to-review button is a .btn inside .tt-feedback');
    const link = container.querySelector('.tt-credit').descendants().find((node) => node.tagName === 'a');
    assert.ok(link.classList.contains('btn'), 'the credit link is a .btn inside .tt-credit');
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
      pick(container, currentTones(container));
      assert.equal(all(container, '.tt-feedback').length, 1, `feedback on round ${i + 1}`);
      next(container);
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

test('terminar sin contestar no dispara la lección: ni puntos ni racha (hallazgo 1)', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await mount();
    byText(container, 'No limit').click();
    byText(container, 'Start').click();
    await tick();
    const lesson = () => dom.events.filter((event) => event.type === 'chino:lesson_done');

    byText(container, 'Finish session').click();
    assert.equal(lesson().length, 0, '«Terminar» sin contestar no cuenta como lección');

    // One answered round is study: the event fires, and it says `examLevel`,
    // never `level`, so gamification does not record a fake HSK level.
    const played = await mount();
    byText(played, 'No limit').click();
    byText(played, 'Start').click();
    await tick();
    pick(played, currentTones(played));
    byText(played, 'Finish session').click();
    assert.equal(lesson().length, 1);
    assert.equal(lesson()[0].detail.lessonId, 'tone-trainer');
    assert.equal(lesson()[0].detail.examLevel, 'tone-trainer');
    assert.equal(lesson()[0].detail.level, undefined);
    assert.equal(lesson()[0].detail.total, 1);
    // It says it is practice, so gamification files it under `practice_done`.
    assert.equal(lesson()[0].detail.practice, true);
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

test('el teclado no le roba Enter a los botones y el foco sigue la ronda (hallazgo 5)', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const container = await startSession(await mount());
    // Focus a tone, pick it with the keyboard: the focus lands on the next
    // column instead of going back to the top of the page.
    let columns = all(container, '.tt-col');
    // The session order is random: 10 tries left a 1-in-60 chance of only
    // one-syllable words (the full suite hit it once). 60 tries is not luck.
    for (let guard = 0; columns.length < 2 && guard < 60; guard += 1) {
      pick(container, currentTones(container));
      next(container);
      columns = all(container, '.tt-col');
    }
    assert.ok(columns.length >= 2, 'a word with two syllables');
    const first = all(columns[0], '.tt-tone')[0];
    first.focus();
    first.click();
    assert.equal(document.activeElement?.dataset?.column, '1', 'el foco pasa a la columna siguiente');

    pick(container, currentTones(container));
    const feedback = all(container, '.tt-feedback')[0];
    assert.ok(feedback, 'the round is answered');
    const add = all(feedback, '.btn').find((node) => node.tagName === 'button');
    assert.ok(add, 'the add-to-review button');

    // Enter on the button belongs to the button: the round must NOT change.
    const before = container.textContent;
    container.dispatch('keydown', { key: 'Enter', target: add });
    assert.equal(container.textContent, before, 'la ronda no cambia');
    assert.equal(all(container, '.tt-feedback').length, 1, 'sigue el resultado a la vista');
    assert.equal(document.activeElement?.dataset?.role, 'tt-next', 'el foco está en «Siguiente»');

    // The shortcut still works when nothing is focused.
    container.dispatch('keydown', { key: 'Enter', target: container });
    assert.equal(all(container, '.tt-feedback').length, 0, 'Enter fuera de un botón pasa de ronda');
    // And the repaint keeps the keyboard inside the round (N1: before, the
    // focus was lost to the detached node / body after every repaint).
    assert.ok(document.activeElement?.classList?.contains('tt-tone'), 'el foco vuelve a la primera columna');
    assert.ok(container.contains(document.activeElement), 'el foco sigue dentro de la pantalla');
    await tick();
    await tick();
  } finally {
    speech.restore();
    restoreFetch();
    dom.restore();
  }
});

/* ------------------------------------------------------------- mis tonos -- */

test('«Mis tonos» pinta los 20 pares, los 5 tonos, las 4 posiciones y las confusiones', async () => {
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const speech = stubSpeech();
  try {
    const pool = buildPool(WORDS.map((word) => ({ ...word, level: 1 })), { ttsAvailable: true });
    const round = (hanzi) => roundOfWord(pool.words.find((word) => word.hanzi === hanzi));
    let stats = emptyStats();
    for (let i = 0; i < 4; i += 1) stats = recordRound(stats, round('北京'), [3, 1]);
    stats = recordRound(stats, round('北京'), [3, 2]);
    stats = recordRound(stats, round('一起'), [3, 3]);
    await storage.set(STATS_STORE, STATS_KEY, stats);
    const container = await mount(['tone-trainer', 'mis-tonos']);

    const cells = all(container, '.tt-heat-cell');
    const pairs = cells.filter((node) => node.dataset.pair);
    assert.equal(pairs.length, 20);
    assert.equal(pairs.filter((node) => node.dataset.level === 'good').length, 1, '3-1 is strong');
    assert.equal(cells.filter((node) => node.dataset.tone).length, 5);
    assert.equal(cells.filter((node) => node.dataset.position).length, 4);
    assert.ok(container.textContent.includes('You pick tone 2 where it was 1 (once).'));
    assert.ok(container.textContent.includes('Accuracy per tone'));
    assert.ok(container.textContent.includes('Accuracy per syllable'));
    assert.ok(container.textContent.includes('Practise'));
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
  stats = recordRound(stats, roundOfWord(buildPool([{ hanzi: '北京', pinyinNumeric: 'Bei3jing1', level: 1 }], { ttsAvailable: true }).words[0]), [3, 2]);
  stats = recordRound(stats, roundOfWord(buildPool([{ hanzi: '北京', pinyinNumeric: 'Bei3jing1', level: 1 }], { ttsAvailable: true }).words[0]), [3, 2]);
  assert.deepEqual(confusionRows(stats), [{ pair: '3-1', other: '3-2', count: 2 }]);
  assert.deepEqual(pairTotals(stats), { answers: 2, correct: 0, accuracy: 0 });
});
