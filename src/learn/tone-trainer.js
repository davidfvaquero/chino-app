/**
 * tone-trainer.js — "Entrenador de tonos": `#/learn/tone-trainer`.
 *
 * A blind listening drill on top of the tone pairs: a two-syllable word plays
 * with speak() (src/audio.js) and the learner taps the pair they hear, with no
 * hanzi and no pinyin on screen. Four views:
 *
 *   setup   rounds (10 / 20 / no limit) and mode (4 easy pairs / the 20 pairs)
 *   play    one word, the pair pad (tone curves, tone colours), Repetir /
 *           Más lento / No lo sé, then immediate feedback (coloured pinyin,
 *           hanzi, meaning and both curves), a repeat in 3–6 rounds on a miss
 *           and "Añadir al repaso"
 *   done    score, the 90 % nudge to the next mode, the shared
 *           'chino:lesson_done' event
 *   stats   "Mis tonos": heat map of the 20 pairs, the 3 worst, the most
 *           frequent confusion per pair, "Practicar mis puntos flojos" and the
 *           3+3 / 不 / 一 notes taken from tone-pairs-data.js
 *
 * The sequencing, the repeat queue, the stats and the weak-pair weighting all
 * come from src/learn/tone-trainer-gen.js (pure, tested on its own); this file
 * only draws and persists. Stats go through src/storage.js under
 * ('progress', 'tone-trainer').
 *
 * Contract (src/screens/learn.js): `titleKey` + `render(container, ctx)`.
 * Every string comes from t('toneTrainer.*') — src/locales/{en,es}.d/tone-trainer.json.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { speak, isTtsAvailable } from '../audio.js';
import { pinyinHtml } from '../tone.js';
import { addToReview, listCards } from '../srs.js';
import { notice } from '../notice.js';
import storage from '../storage.js';
import { agruparPorPares } from './tone-pairs-data.js';
import { tonePath } from './tone-pairs.js';
import * as gen from './tone-trainer-gen.js';

export const titleKey = 'toneTrainer.title';
export const id = 'tone-trainer';

const STYLE_ID = 'tone-trainer-style';
const TONE_DIGITS = [1, 2, 3, 4, 0];

const CSS = `
.tt { display: flex; flex-direction: column; gap: var(--gap); }
.tt-lead { margin: 0; }
.tt-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
.tt-choice { min-height: 52px; padding: 0.5rem 0.75rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; touch-action: manipulation; }
.tt-choice[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); font-weight: 600; }
.tt-row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.tt-status { display: flex; flex-wrap: wrap; gap: 1rem; margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tt-pad { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; }
.tt-key { display: flex; flex-direction: column; align-items: center; gap: 0.15rem; min-height: 84px; padding: 0.4rem 0.25rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; touch-action: manipulation; }
.tt-key:disabled { cursor: default; opacity: 0.75; }
.tt-key.ok { border-color: var(--ok); background: var(--ok-wash); opacity: 1; }
.tt-key.bad { border-color: var(--danger); background: var(--danger-wash); opacity: 1; }
.tt-key-pair { font-size: var(--fs-md); font-weight: 600; font-variant-numeric: tabular-nums; }
.tt-svg { display: block; width: 100%; }
.tt-curve { display: block; width: 100%; max-width: 100%; height: auto; }
.tt-axis { stroke: var(--line); stroke-width: 1.5; }
.tt-line { fill: none; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.tt-line1 { stroke: var(--tone1); }
.tt-line2 { stroke: var(--tone2); }
.tt-line3 { stroke: var(--tone3); }
.tt-line4 { stroke: var(--tone4); }
.tt-line0 { stroke: var(--tone5); }
.tt-feedback { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.75rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--inset); }
.tt-feedback.ok { border-color: var(--ok); }
.tt-feedback.bad { border-color: var(--danger); }
.tt-verdict { margin: 0; font-weight: 600; }
.tt-sound { margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tt-word-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.25rem 0.75rem; }
.tt-hanzi { font-family: var(--font-hanzi); font-size: 2rem; line-height: 1.25; }
.tt-gloss { margin: 0; }
.tt-curves { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
.tt-curves figcaption { font-size: var(--fs-sm); color: var(--ink-soft); }
.tt-curves figure { margin: 0; }
.tt-heat { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.4rem; }
.tt-heat-cell { display: flex; flex-direction: column; align-items: center; gap: 0.1rem; min-height: 52px; padding: 0.35rem 0.2rem; border: 1.5px solid var(--line); border-radius: var(--r-sm); background: var(--inset); font: inherit; color: inherit; }
.tt-heat-cell[data-level="bad"] { background: var(--danger-wash); border-color: var(--danger); }
.tt-heat-cell[data-level="mid"] { background: var(--accent-wash); border-color: var(--edge); }
.tt-heat-cell[data-level="good"] { background: var(--ok-wash); border-color: var(--ok); }
.tt-heat-pair { font-weight: 600; font-variant-numeric: tabular-nums; }
.tt-heat-pct { font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tt-legend { display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); }
.tt-legend span::before { content: ""; display: inline-block; width: 0.7rem; height: 0.7rem; margin-right: 0.3rem; border-radius: 2px; border: 1px solid var(--line); background: var(--inset); vertical-align: -1px; }
.tt-legend [data-level="bad"]::before { background: var(--danger-wash); border-color: var(--danger); }
.tt-legend [data-level="mid"]::before { background: var(--accent-wash); border-color: var(--edge); }
.tt-legend [data-level="good"]::before { background: var(--ok-wash); border-color: var(--ok); }
.tt-list { margin: 0; padding-left: 1.1rem; display: grid; gap: 0.35rem; }
.tt-sandhi-word { font-family: var(--font-hanzi); font-size: 1.15rem; }
@media (min-width: 720px) {
  .tt-choices { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .tt-pad { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .tt-curves { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tt-heat { grid-template-columns: repeat(5, minmax(0, 1fr)); }
}
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

/* ------------------------------------------------------------------ pure -- */

/** Curve SVG of one pair, for the big feedback boxes. */
export function pairCurveSvg(first, second) {
  const path = (tone, x) => `<path class="tt-line tt-line${tone}" d="${tonePath(tone, { x, width: 84, height: 100 })}"></path>`;
  return '<svg class="tt-curve" viewBox="0 0 196 100" aria-hidden="true" focusable="false">'
    + '<line class="tt-axis" x1="4" y1="92" x2="192" y2="92"></line>'
    + path(first, 4) + path(second, 104)
    + '</svg>';
}

/** The same two curves squeezed into a pad button. */
export function pairCurveCompact(first, second) {
  const path = (tone, x) => `<path class="tt-line tt-line${tone}" d="${tonePath(tone, { x, width: 82, height: 56 })}"></path>`;
  return '<svg class="tt-svg" viewBox="0 0 196 60" aria-hidden="true" focusable="false">'
    + path(first, 6) + path(second, 104)
    + '</svg>';
}

/** Heat-map bucket of a stats entry: 'none' | 'bad' | 'mid' | 'good'. */
export function heatLevel(entry) {
  const accuracy = gen.accuracyOf(entry);
  if (accuracy === null) return 'none';
  if (accuracy < 0.5) return 'bad';
  if (accuracy < 0.8) return 'mid';
  return 'good';
}

/** One row per pair that has a recorded confusion, most frequent first. */
export function confusionRows(stats) {
  const base = gen.normalizeStats(stats);
  const rows = [];
  for (const pair of gen.PAIR_KEYS) {
    const top = gen.topConfusion(base, pair);
    if (top) rows.push({ pair, other: top.pair, count: top.count });
  }
  return rows.sort((a, b) => b.count - a.count
    || gen.PAIR_KEYS.indexOf(a.pair) - gen.PAIR_KEYS.indexOf(b.pair));
}

/**
 * First example of each tone change that the data already flags (the same
 * criterion as tone-pairs-data.js: '3-3', 'bu', 'yi'). Nothing is invented.
 */
export function sandhiExamples(groups) {
  const first = (tipo) => {
    for (const list of Object.values(groups ?? {})) {
      for (const word of list ?? []) {
        if (word?.sandhi?.tipo === tipo) {
          return { hanzi: word.hanzi, pinyin: word.pinyin, sonido: word.sandhi.sonido };
        }
      }
    }
    return null;
  };
  return { p33: first('3-3'), bu: first('bu'), yi: first('yi') };
}

/** Whole-deck counters: { answers, correct, accuracy|null }. */
export function totalsOf(stats) {
  const base = gen.normalizeStats(stats);
  let answers = 0;
  let correct = 0;
  for (const pair of gen.PAIR_KEYS) {
    answers += base.pairs[pair].attempts;
    correct += base.pairs[pair].correct;
  }
  return { answers, correct, accuracy: answers ? correct / answers : null };
}

const pct = (value) => String(Math.round((value ?? 0) * 100));

/* ------------------------------------------------------------------ data -- */

/**
 * HSK 1-3 words, their Spanish gloss when the locale is `es`, and the audio
 * index, shaped for the pure generator. `base` / `fetchJson` are injectable
 * for tests; by default both files are read from the app's own origin (no new
 * external request).
 */
export async function loadTrainerData({ base, fetchJson } = {}) {
  const root = base ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');
  const dataBase = new URL('data/', root);
  const get = fetchJson ?? (async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  });
  const levels = [1, 2, 3];
  const [english, spanish, index] = await Promise.all([
    Promise.all(levels.map((level) => get(new URL(`hsk/${level}.json`, dataBase).href))),
    getLocale() === 'es'
      ? Promise.all(levels.map((level) => get(new URL(`es/hsk/${level}.json`, dataBase).href).catch(() => ({ items: [] }))))
      : Promise.resolve([]),
    get(new URL('audio/index.json', root).href).catch(() => ({})),
  ]);
  const items = english.flatMap((file, i) => (file?.items ?? []).map((item) => ({ ...item, level: levels[i] })));
  const esItems = spanish.flatMap((file) => file?.items ?? []);
  const esByHanzi = new Map();
  for (const item of esItems) {
    if (item?.hanzi && typeof item.english === 'string' && item.english.trim()) esByHanzi.set(item.hanzi, item.english.trim());
  }
  const merged = items.map((item) => (esByHanzi.has(item.hanzi) ? { ...item, es: esByHanzi.get(item.hanzi) } : item));
  const audioIndex = index && typeof index === 'object' ? index : {};
  const hasAudio = Object.keys(audioIndex).length > 0;
  const ttsAvailable = isTtsAvailable();
  return {
    pool: gen.buildPool(merged, { audioIndex, ttsAvailable }),
    groups: agruparPorPares(merged, esItems),
    hasAudio,
    ttsAvailable,
  };
}

/* ---------------------------------------------------------------- render -- */

export async function render(container, ctx) {
  ensureStyles();

  let data = null;
  let error = null;
  let stats = gen.emptyStats();
  let added = new Set();
  let view = ctx?.route?.segments?.[1] === 'mis-tonos' ? 'stats' : 'setup';
  let setup = { rounds: 10, mode: 'all' };
  let session = null;
  let round = null;
  let picked = null;
  let result = null;
  let streak = 0;
  let best = 0;
  let sessionCorrect = 0;
  let sessionAnswered = 0;
  let audioFailed = false;
  let finished = false;

  const ttsOk = isTtsAvailable();
  const canPlay = () => Boolean(data && (data.ttsAvailable || data.hasAudio));
  const gloss = (word) => word?.es ?? word?.english ?? '';
  const toneName = (tone) => t(`tones.toneName.${tone}`);
  const pairLabel = (key) => key ?? '';
  const digits = (key) => {
    const [first, second] = key.split('-').map(Number);
    return [
      h('span', { class: `tone tone${first}`, text: String(first) }),
      h('span', { text: '-' }),
      h('span', { class: `tone tone${second}`, text: String(second) }),
    ];
  };

  function saveStats() {
    storage.set(gen.STATS_STORE, gen.STATS_KEY, stats).catch((err) => {
      console.warn('tone-trainer: could not save the stats', err);
    });
  }

  function playAudio({ rate } = {}) {
    if (!round) return;
    speak(round.hanzi, typeof rate === 'number' ? { rate } : undefined).then((out) => {
      if (out?.ok || audioFailed) return;
      audioFailed = true;
      draw();
    });
  }

  /* --- setup --- */
  function setupView() {
    const roundChoice = (value, label) => h('button', {
      type: 'button',
      class: 'tt-choice',
      'aria-pressed': String(setup.rounds === value),
      text: label,
      onclick: () => { setup = { ...setup, rounds: value }; draw(); },
    });
    const modeChoice = (value, label) => h('button', {
      type: 'button',
      class: 'tt-choice',
      'aria-pressed': String(setup.mode === value),
      text: label,
      onclick: () => { setup = { ...setup, mode: value }; draw(); },
    });
    const easy = setup.mode === 'easy' && data ? gen.easyPairKeys(data.pool).join(' · ') : null;
    return h(
      'section',
      { class: 'tt card' },
      h('h2', { text: t('toneTrainer.setupTitle') }),
      h('p', { class: 'tt-lead', text: t('toneTrainer.intro') }),
      !canPlay() ? h('p', { class: 'hint', text: t('toneTrainer.noAudio') }) : null,
      h('fieldset', { class: 'field' },
        h('legend', { text: t('toneTrainer.roundsLabel') }),
        h('div', { class: 'tt-choices' },
          roundChoice(10, t('toneTrainer.rounds10')),
          roundChoice(20, t('toneTrainer.rounds20')),
          roundChoice(0, t('toneTrainer.roundsUnlimited')))),
      h('fieldset', { class: 'field' },
        h('legend', { text: t('toneTrainer.modeLabel') }),
        h('div', { class: 'tt-choices' },
          modeChoice('easy', t('toneTrainer.modeEasy')),
          modeChoice('all', t('toneTrainer.modeAll'))),
        setup.mode === 'easy'
          ? h('p', { class: 'hint', text: easy ? `${t('toneTrainer.easyHint')} ${easy}` : t('toneTrainer.easyHint') })
          : null),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t('toneTrainer.start'),
          disabled: !canPlay(),
          onclick: () => startSession(setup.mode, setup.rounds),
        }),
        h('button', {
          type: 'button',
          class: 'btn ghost',
          text: t('toneTrainer.myTones'),
          onclick: () => { view = 'stats'; draw(); },
        })),
    );
  }

  /* --- play --- */
  function startSession(mode, rounds) {
    if (!data || !gen.poolPairs(data.pool).length) {
      notice('toneTrainer.noWords');
      return;
    }
    session = gen.createSession({
      seed: `${Date.now()}-${Math.random()}`,
      mode,
      rounds,
      pool: data.pool,
    });
    round = null;
    picked = null;
    result = null;
    streak = 0;
    sessionCorrect = 0;
    sessionAnswered = 0;
    finished = false;
    audioFailed = false;
    view = 'play';
    serveRound();
  }

  function serveRound() {
    if (!session || gen.isSessionDone(session)) {
      finishSession();
      return;
    }
    try {
      const step = gen.nextRound(session, { pool: data.pool, stats });
      session = step.session;
      round = step.round;
    } catch (err) {
      console.warn('tone-trainer: no round', err);
      round = null;
      finishSession();
      return;
    }
    if (!round) {
      finishSession();
      return;
    }
    picked = null;
    result = null;
    draw();
    playAudio();
  }

  function answer(key) {
    if (!round || result) return;
    const outcome = gen.answerRound(session, round, key, { stats });
    session = outcome.session;
    stats = outcome.stats;
    picked = key;
    result = outcome;
    sessionAnswered += 1;
    if (outcome.correct) {
      sessionCorrect += 1;
      streak += 1;
      best = Math.max(best, streak);
    } else {
      streak = 0;
    }
    saveStats();
    draw();
  }

  function finishSession() {
    if (finished) return;
    finished = true;
    view = 'done';
    draw();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('chino:lesson_done', {
        detail: { level: id, lessonId: id, score: sessionCorrect, total: sessionAnswered },
      }));
    }
  }

  function feedbackView(roundData) {
    const correctKey = roundData.pair;
    const yourKey = picked;
    const figure = (key, captionKey) => (key
      ? h('figure', null,
        h('figcaption', { text: t(captionKey) }),
        h('div', { html: pairCurveSvg(Number(key[0]), Number(key[2])) }),
        h('p', { class: 'tt-sound', text: key }))
      : null);
    const isAdded = added.has(roundData.hanzi);
    return h(
      'div',
      { class: `tt-feedback${result?.correct ? ' ok' : ' bad'}`, role: 'status' },
      h('p', {
        class: 'tt-verdict',
        text: t(result?.correct ? 'toneTrainer.correct' : 'toneTrainer.wrong', { pair: correctKey }),
      }),
      h('div', { class: 'tt-word-head' },
        h('span', { class: 'tt-hanzi', lang: 'zh-Hans', text: roundData.hanzi }),
        h('span', { class: 'pinyin', html: pinyinHtml(roundData.pinyin) })),
      gloss(roundData) ? h('p', { class: 'tt-gloss', text: gloss(roundData) }) : null,
      h('div', { class: 'tt-curves' },
        figure(correctKey, 'toneTrainer.correctAnswer'),
        yourKey && yourKey !== correctKey ? figure(yourKey, 'toneTrainer.youSaid') : null),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn sm',
          text: t(isAdded ? 'toneTrainer.added' : 'toneTrainer.addToReview'),
          disabled: isAdded,
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              const out = await addToReview({
                hanzi: roundData.hanzi,
                pinyin: roundData.pinyin,
                pinyinNumeric: roundData.pinyinNumeric,
                english: roundData.english,
                source: 'tone-trainer',
              });
              added.add(roundData.hanzi);
              button.textContent = t('toneTrainer.added');
              notice(out.created ? 'toneTrainer.addedToReview' : 'toneTrainer.alreadyInReview');
            } catch (err) {
              console.warn('tone-trainer: add to review failed', err);
              button.disabled = false;
              button.textContent = t('toneTrainer.addError');
            }
          },
        }),
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t(gen.isSessionDone(session) || !round ? 'toneTrainer.seeResult' : 'toneTrainer.next'),
          onclick: serveRound,
        })),
    );
  }

  function playView() {
    if (!round) return h('section', { class: 'tt card' }, h('p', { class: 'hint', text: t('toneTrainer.loading') }));
    const options = gen.modePairs(session, data.pool);
    const pad = options.map((key) => {
      const state = !result ? '' : key === round.pair ? ' ok' : key === picked ? ' bad' : '';
      const [first, second] = key.split('-').map(Number);
      return h('button', {
        type: 'button',
        class: `tt-key${state}`,
        disabled: Boolean(result),
        'data-pair': key,
        'aria-label': t('toneTrainer.pairChoice', {
          first: toneName(first),
          second: toneName(second),
        }),
        onclick: () => answer(key),
      },
      h('span', { class: 'tt-svg', html: pairCurveCompact(first, second) }),
      h('span', { class: 'tt-key-pair' }, ...digits(key)));
    });
    const total = session.rounds;
    return h(
      'section',
      { class: 'tt card' },
      h('h2', { text: t('toneTrainer.title') }),
      h('p', { class: 'tt-status' },
        h('span', { text: total ? t('toneTrainer.round', { n: session.round, total }) : t('toneTrainer.roundNoLimit', { n: session.round }) }),
        h('span', { text: t('toneTrainer.streak', { n: streak }) })),
      h('p', { class: 'tt-lead', text: t('toneTrainer.listen') }),
      !canPlay() || audioFailed ? h('p', { class: 'hint', text: t('toneTrainer.audioFailed') }) : null,
      h('div', { class: 'tt-row' },
        h('button', { type: 'button', class: 'btn', text: t('toneTrainer.replay'), onclick: () => playAudio() }),
        ttsOk ? h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.slower'), onclick: () => playAudio({ rate: 0.6 }) }) : null,
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.dontKnow'), disabled: Boolean(result), onclick: () => answer(null) }),
        total ? null : h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.finish'), onclick: finishSession })),
      result ? feedbackView(round) : null,
      h('div', { class: 'tt-pad' }, ...pad),
    );
  }

  /* --- done --- */
  function doneView() {
    const accuracy = sessionAnswered ? sessionCorrect / sessionAnswered : 0;
    const next = accuracy > gen.MASTERY.accuracy && sessionAnswered >= gen.MASTERY.minAnswers
      ? gen.NEXT_MODE[session?.mode] ?? null
      : null;
    return h(
      'section',
      { class: 'tt card' },
      h('h2', { text: t('toneTrainer.sessionDone') }),
      h('p', { class: 'tt-lead', text: t('toneTrainer.score', { correct: sessionCorrect, total: sessionAnswered }) }),
      h('p', { class: 'tt-status' },
        h('span', { text: t('toneTrainer.sessionAccuracy', { pct: pct(accuracy) }) }),
        h('span', { text: t('toneTrainer.streak', { n: best }) })),
      next
        ? h('p', { class: 'tt-lead', text: t('toneTrainer.advance', { mode: t(`toneTrainer.modeNames.${next}`) }) })
        : null,
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: next
            ? t('toneTrainer.advanceButton', { mode: t(`toneTrainer.modeNames.${next}`) })
            : t('toneTrainer.again'),
          onclick: () => startSession(next ?? session?.mode ?? setup.mode, setup.rounds),
        }),
        next
          ? h('button', {
            type: 'button',
            class: 'btn ghost',
            text: t('toneTrainer.again'),
            onclick: () => startSession(session?.mode ?? setup.mode, setup.rounds),
          })
          : null,
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.myTones'), onclick: () => { view = 'stats'; draw(); } }),
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.changeSetup'), onclick: () => { view = 'setup'; draw(); } })),
    );
  }

  /* --- stats ("Mis tonos") --- */
  function statsView() {
    const total = totalsOf(stats);
    const normal = gen.normalizeStats(stats);
    const worst = gen.worstPairs(normal, { count: 3 });
    const confusions = confusionRows(normal);
    const sandhi = sandhiExamples(data?.groups);
    const cell = (key) => {
      const entry = normal.pairs[key];
      const level = heatLevel(entry);
      const accuracy = gen.accuracyOf(entry);
      return h('div', {
        class: 'tt-heat-cell',
        'data-level': level,
        'data-pair': key,
        'aria-label': accuracy === null
          ? t('toneTrainer.heatUnseen', { pair: key })
          : t('toneTrainer.heatLabel', { pair: key, n: entry.attempts, pct: pct(accuracy) }),
      },
      h('span', { class: 'tt-heat-pair' }, ...digits(key)),
      h('span', { class: 'tt-heat-pct', text: accuracy === null ? '—' : `${pct(accuracy)} %` }));
    };
    const sandhiRow = (label, example) => h('li', null,
      h('span', { text: t(label) }),
      example
        ? h('span', null, ' ',
          h('span', { class: 'tt-sandhi-word', lang: 'zh-Hans', text: example.hanzi }),
          ' ',
          h('span', { text: t('toneTrainer.soundsLike', { pinyin: example.sonido }) }))
        : null);
    return h(
      'section',
      { class: 'tt card' },
      h('h2', { text: t('toneTrainer.statsTitle') }),
      h('p', { class: 'tt-lead', text: t('toneTrainer.statsIntro') }),
      h('p', { class: 'tt-status' },
        h('span', { text: t('toneTrainer.totalAnswers', { n: total.answers }) }),
        h('span', { text: t('toneTrainer.overallAccuracy', { pct: pct(total.accuracy) }) })),
      h('h3', { text: t('toneTrainer.heatTitle') }),
      h('div', { class: 'tt-heat' }, ...gen.PAIR_KEYS.map(cell)),
      h('p', { class: 'tt-legend' },
        h('span', { 'data-level': 'none', text: t('toneTrainer.heatLegendNone') }),
        h('span', { 'data-level': 'bad', text: t('toneTrainer.heatLegendBad') }),
        h('span', { 'data-level': 'mid', text: t('toneTrainer.heatLegendMid') }),
        h('span', { 'data-level': 'good', text: t('toneTrainer.heatLegendGood') })),
      h('h3', { text: t('toneTrainer.worstTitle') }),
      total.answers
        ? h('ul', { class: 'tt-list' }, ...worst.map((row) => h('li', {
          text: row.attempts
            ? t('toneTrainer.worstRow', { pair: row.pair, pct: pct(row.accuracy), n: row.attempts })
            : t('toneTrainer.worstUnseen', { pair: row.pair }),
        })))
        : h('p', { class: 'hint', text: t('toneTrainer.worstEmpty') }),
      h('h3', { text: t('toneTrainer.confusionsTitle') }),
      confusions.length
        ? h('ul', { class: 'tt-list' }, ...confusions.map((row) => h('li', {
          text: t(row.count === 1 ? 'toneTrainer.confusionRowOne' : 'toneTrainer.confusionRow', {
            pair: row.pair,
            other: row.other,
            n: row.count,
          }),
        })))
        : h('p', { class: 'hint', text: t('toneTrainer.confusionsEmpty') }),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t('toneTrainer.weakButton'),
          disabled: !canPlay(),
          onclick: () => startSession('weak', setup.rounds),
        }),
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.changeSetup'), onclick: () => { view = 'setup'; draw(); } })),
      h('p', { class: 'hint', text: t('toneTrainer.weakHint') }),
      h('h3', { text: t('toneTrainer.sandhiTitle') }),
      h('ul', { class: 'tt-list' },
        sandhiRow('toneTrainer.sandhi33', sandhi.p33),
        sandhiRow('toneTrainer.sandhiBu', sandhi.bu),
        sandhiRow('toneTrainer.sandhiYi', sandhi.yi)),
    );
  }

  /* --- shell --- */
  function draw() {
    reset(container);
    if (error) {
      container.append(h('section', { class: 'card' }, h('p', { text: t('toneTrainer.error', { message: error }) })));
      return;
    }
    if (!data) {
      container.append(h('p', { class: 'pill', text: t('toneTrainer.loading') }));
      return;
    }
    if (view === 'play') container.append(playView());
    else if (view === 'done') container.append(doneView());
    else if (view === 'stats') container.append(statsView());
    else container.append(setupView());
  }

  draw();
  try {
    [data, stats, added] = await Promise.all([
      loadTrainerData(),
      storage.get(gen.STATS_STORE, gen.STATS_KEY).then((value) => gen.normalizeStats(value)),
      listCards().then((cards) => new Set(cards.map((card) => card.hanzi).filter(Boolean))).catch(() => new Set()),
    ]);
  } catch (err) {
    console.warn('tone-trainer: cannot load the words', err);
    error = String(err?.message ?? err);
  }
  draw();
}
