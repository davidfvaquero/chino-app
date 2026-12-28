/**
 * tone-pairs.js — "Tone pairs" area: `#/learn/tone-pairs`.
 *
 * Almost every Chinese word has two syllables, so the pair of tones (1-1 …
 * 4-4, plus the neutral-second ones 1-0 … 4-0) is what decides whether a word
 * sounds right. The screen is three views:
 *
 *   grid      the 20 pairs with their word count, coloured by tone
 *   pair      tone curve of the two syllables, how it sounds, the words
 *             (hanzi, coloured pinyin, meaning, audio, add to review) and the
 *             tone-sandhi notes (3+3, 不, 一)
 *   practice  10 rounds: a word plays, pick its tone pair out of four
 *
 * Data comes from src/learn/tone-pairs-data.js (agruparPorPares) over the HSK
 * 1-3 lists; tone colours and pinyin come from src/tone.js, audio from
 * src/audio.js, the review deck from src/srs.js. Practice ends with the shared
 * 'chino:lesson_done' event (src/gamification-wire.js).
 *
 * Contract (src/screens/learn.js): `titleKey` + `render(container, ctx)`.
 * Every string comes from t('tonePairs.*') — src/locales/{en,es}.d/tone-pairs.json.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { speak, isTtsAvailable } from '../audio.js';
import { pinyinHtml } from '../tone.js';
import { addToReview, listCards } from '../srs.js';
import { notice } from '../notice.js';
import { agruparPorPares } from './tone-pairs-data.js';

export const titleKey = 'tonePairs.title';
export const id = 'tone-pairs';

/** Rounds of one practice run. */
export const PRACTICE_ROUNDS = 10;

const TONES = [1, 2, 3, 4];
const NEUTRAL_SECONDS = [0];
const STYLE_ID = 'tone-pairs-style';

/** Chao pitch contours (1 = lowest, 5 = highest), one point per level step. */
const CONTOUR = { 1: [5, 5], 2: [3, 5], 3: [2, 1, 4], 4: [5, 1], 0: [3, 3] };

const CSS = `
.tp { display: flex; flex-direction: column; gap: var(--gap); }
.tp-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.5rem; }
.tp-cell { position: relative; display: flex; flex-direction: column; align-items: center; gap: 0.15rem; min-height: 64px; padding: 0.65rem 0.25rem 0.5rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; touch-action: manipulation; }
.tp-cell::before { content: ""; position: absolute; inset: 0 0 auto; height: 4px; border-radius: var(--r-md) var(--r-md) 0 0; background: linear-gradient(90deg, var(--tp-a) 50%, var(--tp-b) 50%); }
.tp-cell[data-empty="true"] { border-color: var(--line); background: var(--inset); color: var(--ink-soft); cursor: default; }
.tp-pair { font-size: var(--fs-md); font-weight: 600; letter-spacing: -0.01em; }
.tp-n { font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tp-cell[data-first="0"] { --tp-a: var(--tone5); --tp-b: var(--tone5); }
.tp-cell[data-first="1"] { --tp-a: var(--tone1); }
.tp-cell[data-first="2"] { --tp-a: var(--tone2); }
.tp-cell[data-first="3"] { --tp-a: var(--tone3); }
.tp-cell[data-first="4"] { --tp-a: var(--tone4); }
.tp-cell[data-second="0"] { --tp-b: var(--tone5); }
.tp-cell[data-second="1"] { --tp-b: var(--tone1); }
.tp-cell[data-second="2"] { --tp-b: var(--tone2); }
.tp-cell[data-second="3"] { --tp-b: var(--tone3); }
.tp-cell[data-second="4"] { --tp-b: var(--tone4); }
.tp-curve { width: 100%; max-width: 22rem; height: auto; }
.tp-axis { stroke: var(--line); stroke-width: 1.5; }
.tp-line { fill: none; stroke-width: 3; stroke-linecap: round; }
.tp-line1 { stroke: var(--tone1); }
.tp-line2 { stroke: var(--tone2); }
.tp-line3 { stroke: var(--tone3); }
.tp-line4 { stroke: var(--tone4); }
.tp-line0 { stroke: var(--tone5); }
.tp-sound { margin: 0; font-size: var(--fs-md); }
.tp-words { margin: 0; }
.tp-word { display: flex; flex-direction: column; gap: 0.25rem; }
.tp-word-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.25rem 0.75rem; }
.tp-hanzi { font-family: var(--font-hanzi); font-size: 1.75rem; line-height: 1.3; }
.tp-word .tp-pinyin { margin: 0; }
.tp-gloss { margin: 0; }
.tp-sandhi { margin: 0; color: var(--ink-soft); font-size: var(--fs-sm); }
.tp-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.25rem; }
.tp-notes { margin: 0; padding-left: 1.1rem; display: grid; gap: 0.35rem; }
.tp-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; }
.tp-option { min-height: 56px; padding: 0.5rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; font-size: 1.2rem; touch-action: manipulation; }
.tp-option:disabled { cursor: default; }
.tp-option.ok { border-color: var(--ok); background: var(--ok-wash); }
.tp-option.bad { border-color: var(--danger); background: var(--danger-wash); }
.tp-status { display: flex; flex-wrap: wrap; gap: 1rem; margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tp-lead { margin: 0; }
.tp-trainer-box { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.6rem 0.75rem; border: 1.5px solid var(--accent); border-radius: var(--r-md); background: var(--accent-wash); }
.tp-trainer-box .tp-lead { flex: 1 1 12rem; }
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

/* ------------------------------------------------------------------ pure -- */

/**
 * SVG path of one tone contour.
 * @param {number} tone 1-4 or 0 (neutral).
 * @returns {string} "M… L…" path data inside a 200 × 100 box.
 */
export function tonePath(tone, { x = 8, width = 84, height = 100 } = {}) {
  const shape = CONTOUR[tone] ?? CONTOUR[0];
  const step = shape.length > 1 ? width / (shape.length - 1) : width;
  const y = (pitch) => height - height * 0.08 - ((pitch - 1) / 4) * height * 0.84;
  return shape.map((pitch, i) => `${i ? 'L' : 'M'}${(x + i * step).toFixed(1)} ${y(pitch).toFixed(1)}`).join(' ');
}

/** '2-3' -> [2, 3]; anything else -> null. */
export function parsePair(key) {
  const match = /^([0-4])-([0-4])$/.exec(String(key ?? ''));
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

/** Flat pool of the grouped words, one per hanzi: [{hanzi, pinyin, key}]. */
export function wordsOf(groups) {
  const seen = new Map();
  for (const [key, list] of Object.entries(groups ?? {})) {
    for (const word of list ?? []) {
      if (word?.hanzi && !seen.has(word.hanzi)) seen.set(word.hanzi, { ...word, key });
    }
  }
  return [...seen.values()];
}

/** Fisher–Yates on a copy. */
function shuffle(items, rnd = Math.random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Every pair key of the grid, in reading order. */
export function allPairs() {
  return [...TONES.flatMap((first) => TONES.map((second) => `${first}-${second}`)),
    ...TONES.map((first) => `${first}-0`)];
}

/**
 * Practice rounds: a word, its pair as answer and 3 wrong pairs, shuffled.
 * @returns {Array<{hanzi:string, pinyin:string, answer:string, options:string[]}>}
 */
export function buildRounds(words, { count = PRACTICE_ROUNDS, rnd = Math.random } = {}) {
  return shuffle(words, rnd)
    .slice(0, count)
    .map((word) => {
      const answer = word.key;
      const wrong = shuffle(allPairs().filter((key) => key !== answer), rnd).slice(0, 3);
      return { hanzi: word.hanzi, pinyin: word.pinyin, answer, options: shuffle([answer, ...wrong], rnd) };
    });
}

/* ------------------------------------------------------------------ data -- */

const DEFAULT_BASE = new URL('data/', typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');

/**
 * The 20 groups, HSK 1-3. English items always come from `data/hsk/`; in the
 * Spanish locale `data/es/hsk/` adds the `es` gloss (see tone-pairs-data.js).
 * `base` / `fetchJson` are injectable for tests.
 */
export async function loadGroups({ base = DEFAULT_BASE, fetchJson } = {}) {
  const get = fetchJson ?? (async (name) => {
    const res = await fetch(new URL(name, base));
    if (!res.ok) throw new Error(`${res.status}`);
    return res.json();
  });
  const levels = [1, 2, 3];
  const [english, spanish] = await Promise.all([
    Promise.all(levels.map((level) => get(`hsk/${level}.json`))),
    getLocale() === 'es'
      ? Promise.all(levels.map((level) => get(`es/hsk/${level}.json`).catch(() => ({ items: [] }))))
      : Promise.resolve([]),
  ]);
  const items = english.flatMap((file) => file?.items ?? []);
  const esItems = spanish.flatMap((file) => file?.items ?? []);
  return agruparPorPares(items, esItems);
}

/* ---------------------------------------------------------------- render -- */

export async function render(container, ctx) {
  ensureStyles();

  const ttsOk = isTtsAvailable();

  let groups = null;
  let error = null;
  let view = 'grid';          // 'grid' | 'pair' | 'practice'
  let pairKey = null;
  let added = new Set();
  const practice = { rounds: [], index: 0, chosen: null, correct: 0, streak: 0, best: 0, done: false, silent: false };

  const gloss = (word) => word.es ?? word.english ?? '';
  const toneName = (tone) => t(`tones.toneName.${tone}`);
  const digited = (key) => {
    const [first, second] = parsePair(key) ?? [0, 0];
    return [
      h('span', { class: `tone tone${first}`, text: String(first) }),
      h('span', { text: '-' }),
      h('span', { class: `tone tone${second}`, text: String(second) }),
    ];
  };

  const back = (label, to) => h('button', { type: 'button', class: 'btn ghost', text: label, onclick: () => { view = to; draw(); } });

  /* --- grid --- */
  function cell(key) {
    const [first, second] = parsePair(key);
    const count = groups[key]?.length ?? 0;
    const empty = count === 0;
    return h(
      'button',
      {
        type: 'button',
        class: 'tp-cell',
        'data-first': String(first),
        'data-second': String(second),
        'data-empty': String(empty),
        disabled: empty,
        'aria-label': empty
          ? t('tonePairs.cellEmpty', { first: toneName(first), second: toneName(second) })
          : t('tonePairs.cellLabel', {
            first: toneName(first),
            second: toneName(second),
            n: count,
          }),
        onclick: () => { pairKey = key; view = 'pair'; draw(); },
      },
      h('span', { class: 'tp-pair', text: `${first}-${second}` }),
      h('span', { class: 'tp-n', text: empty ? t('tonePairs.emptyPair') : String(count) }),
    );
  }

  function gridView() {
    const grid = h('div', { class: 'tp-grid' }, ...TONES.flatMap((first) => TONES.map((second) => cell(`${first}-${second}`))));
    const neutral = h('div', { class: 'tp-grid' }, ...TONES.flatMap((first) => NEUTRAL_SECONDS.map((second) => cell(`${first}-${second}`))));
    return h(
      'section',
      { class: 'tp card' },
      h('p', { class: 'tp-lead', text: t('tonePairs.intro') }),
      h('div', { class: 'tp-trainer-box' },
        h('p', { class: 'hint tp-lead', text: t('toneTrainer.openHint') }),
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t('toneTrainer.open'),
          onclick: () => ctx.navigate('learn/tone-trainer'),
        })),
      h('h2', { text: t('tonePairs.gridTitle') }),
      h('p', { class: 'hint tp-lead', text: t('tonePairs.gridHint') }),
      grid,
      h('h3', { text: t('tonePairs.neutralRow') }),
      neutral,
    );
  }

  /* --- pair --- */
  function curve(first, second) {
    const svg = `<svg class="tp-curve" viewBox="0 0 200 100" aria-hidden="true" focusable="false">` +
      `<line class="tp-axis" x1="8" y1="92" x2="192" y2="92"></line>` +
      `<path class="tp-line tp-line${first}" d="${tonePath(first)}"></path>` +
      `<path class="tp-line tp-line${second}" d="${tonePath(second, { x: 108 })}"></path>` +
      `</svg>`;
    return h('div', { class: 'tp-curve-box', html: svg });
  }

  function wordRow(word) {
    const isAdded = added.has(word.hanzi);
    const actions = [
      ttsOk
        ? h('button', {
          type: 'button',
          class: 'btn ghost sm',
          text: t('tonePairs.play'),
          'aria-label': t('tonePairs.playFor', { hanzi: word.hanzi }),
          onclick: () => speak(word.hanzi),
        })
        : null,
      h('button', {
        type: 'button',
        class: 'btn sm',
        text: t(isAdded ? 'tonePairs.added' : 'tonePairs.addToReview'),
        disabled: isAdded,
        onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const result = await addToReview({
              hanzi: word.hanzi,
              trad: word.trad,
              pinyin: word.pinyin,
              pinyinNumeric: word.pinyinNumeric,
              english: word.english,
              source: 'tone-pairs',
            });
            added.add(word.hanzi);
            button.textContent = t('tonePairs.added');
            notice(result.created ? 'tonePairs.addedToReview' : 'tonePairs.alreadyInReview');
          } catch (err) {
            console.warn('tone-pairs: add to review failed', err);
            button.disabled = false;
            button.textContent = t('tonePairs.addError');
          }
        },
      }),
    ];
    return h(
      'li',
      { class: 'list-row tp-word' },
      h('div', { class: 'tp-word-head' },
        h('span', { class: 'tp-hanzi', lang: 'zh-Hans', text: word.hanzi }),
        h('span', { class: 'pinyin tp-pinyin', html: pinyinHtml(word.pinyin) })),
      gloss(word) ? h('p', { class: 'tp-gloss', text: gloss(word) }) : null,
      word.sandhi ? h('p', { class: 'tp-sandhi', text: t('tonePairs.sandhiWord', { pinyin: word.sandhi.sonido }) }) : null,
      word.sandhi || ttsOk ? h('div', { class: 'tp-actions' }, ...actions.filter(Boolean)) : null,
    );
  }

  function pairView() {
    const [first, second] = parsePair(pairKey);
    const list = groups[pairKey] ?? [];
    const visible = list.slice(0, 6);
    const rest = list.slice(6);
    const wordList = (words, withSummary) => h(
      withSummary ? 'details' : 'div',
      { class: 'tp-words' },
      withSummary ? h('summary', { text: t('tonePairs.showAll', { n: list.length }) }) : null,
      h('ul', { class: 'list' }, ...words.map(wordRow)),
    );
    return h(
      'section',
      { class: 'tp card' },
      back(t('tonePairs.back'), 'grid'),
      h('h2', { text: t('tonePairs.detailTitle', { pair: `${first}-${second}` }) }),
      curve(first, second),
      h('p', { class: 'tp-sound', text: t('tonePairs.sound', { first: t(`tonePairs.shape${first}`), second: t(`tonePairs.shape${second}`) }) }),
      h('h3', { text: t('tonePairs.sandhiTitle') }),
      h('ul', { class: 'tp-notes' },
        h('li', { text: t('tonePairs.sandhi33') }),
        h('li', { text: t('tonePairs.sandhiBu') }),
        h('li', { text: t('tonePairs.sandhiYi') })),
      h('h3', { text: t('tonePairs.wordsTitle') }),
      list.length
        ? h('div', { class: 'tp-words-box' },
          wordList(visible, false),
          rest.length ? wordList(rest, true) : null)
        : h('p', { class: 'hint', text: t('tonePairs.noWords') }),
      h('div', { class: 'tp-actions' },
        h('button', { type: 'button', class: 'btn primary', text: t('tonePairs.practiceButton'), onclick: startPractice })),
    );
  }

  /* --- practice --- */
  function speakCurrent() {
    if (!ttsOk || practice.done) return;
    speak(practice.rounds[practice.index]?.hanzi ?? '').then((result) => {
      if (result?.ok || practice.silent) return;
      practice.silent = true;
      draw();
    });
  }

  function startPractice() {
    const rounds = buildRounds(wordsOf(groups));
    if (!rounds.length) return;
    Object.assign(practice, { rounds, index: 0, chosen: null, correct: 0, streak: 0, best: 0, done: false, silent: !ttsOk });
    view = 'practice';
    draw();
    speakCurrent();
  }

  function answer(key) {
    if (practice.chosen || practice.done) return;
    practice.chosen = key;
    const round = practice.rounds[practice.index];
    if (key === round.answer) {
      practice.correct += 1;
      practice.streak += 1;
      practice.best = Math.max(practice.best, practice.streak);
    } else {
      practice.streak = 0;
    }
    draw();
  }

  function nextRound() {
    if (practice.index + 1 >= practice.rounds.length) {
      practice.done = true;
      draw();
      window.dispatchEvent(new CustomEvent('chino:lesson_done', {
        detail: { level: id, lessonId: id, score: practice.correct, total: practice.rounds.length },
      }));
      return;
    }
    practice.index += 1;
    practice.chosen = null;
    draw();
    speakCurrent();
  }

  function practiceView() {
    const round = practice.rounds[practice.index];
    if (practice.done) {
      return h(
        'section',
        { class: 'tp card' },
        h('h2', { text: t('tonePairs.practiceDone') }),
        h('p', { class: 'tp-sound', text: t('tonePairs.practiceScore', { correct: practice.correct, total: practice.rounds.length }) }),
        h('p', { class: 'tp-status', text: t('tonePairs.practiceBest', { n: practice.best }) }),
        h('div', { class: 'tp-actions' },
          h('button', { type: 'button', class: 'btn primary', text: t('tonePairs.practiceAgain'), onclick: startPractice }),
          h('button', { type: 'button', class: 'btn ghost', text: t('tonePairs.practiceBack'), onclick: () => { view = 'grid'; draw(); } })),
      );
    }
    const options = round.options.map((key) => {
      const state = !practice.chosen ? '' : key === round.answer ? ' ok' : key === practice.chosen ? ' bad' : '';
      return h('button', {
        type: 'button',
        class: `tp-option${state}`,
        disabled: Boolean(practice.chosen),
        'aria-label': t('tonePairs.cellLabel', {
          first: toneName(parsePair(key)[0]),
          second: toneName(parsePair(key)[1]),
          n: groups[key]?.length ?? 0,
        }),
        onclick: () => answer(key),
      }, ...digited(key));
    });
    return h(
      'section',
      { class: 'tp card' },
      h('h2', { text: t('tonePairs.practiceTitle') }),
      h('p', { class: 'tp-status' },
        h('span', { text: t('tonePairs.practiceRound', { n: practice.index + 1, total: practice.rounds.length }) }),
        h('span', { text: t('tonePairs.practiceStreak', { n: practice.streak }) })),
      h('p', { class: 'tp-lead', text: t('tonePairs.practiceListen') }),
      !ttsOk || practice.silent ? h('p', { class: 'hint', text: t('tonePairs.ttsUnavailable') }) : null,
      h('div', { class: 'tp-actions' },
        h('button', {
          type: 'button',
          class: 'btn',
          text: t('tonePairs.practiceReplay'),
          disabled: !ttsOk || practice.silent,
          onclick: () => speak(round.hanzi),
        })),
      !practice.chosen ? null : h('p', { class: 'pinyin tp-pinyin', html: pinyinHtml(round.pinyin) }),
      h('div', { class: 'tp-options' }, ...options),
      practice.chosen
        ? h('div', { class: 'tp-actions' },
          h('p', { class: 'tp-lead', text: t(practice.chosen === round.answer ? 'tonePairs.practiceCorrect' : 'tonePairs.practiceWrong') }),
          h('button', {
            type: 'button',
            class: 'btn primary',
            text: t(practice.index + 1 >= practice.rounds.length ? 'tonePairs.practiceFinish' : 'tonePairs.practiceNext'),
            onclick: nextRound,
          }))
        : null,
    );
  }

  /* --- shell --- */
  function draw() {
    reset(container);
    if (error) {
      container.append(h('section', { class: 'card' }, h('p', { text: t('tonePairs.error', { message: error }) })));
      return;
    }
    if (!groups) {
      container.append(h('p', { class: 'pill', text: t('tonePairs.loading') }));
      return;
    }
    if (view === 'pair') container.append(pairView());
    else if (view === 'practice') container.append(practiceView());
    else container.append(gridView());
  }

  draw();
  try {
    groups = await loadGroups();
    added = new Set((await listCards()).map((card) => card.hanzi).filter(Boolean));
  } catch (err) {
    console.warn('tone-pairs: cannot load the words', err);
    error = String(err?.message ?? err);
  }
  draw();
}
