/**
 * tone-trainer.js — "Entrenador de tonos": `#/learn/tone-trainer`.
 *
 * The Dong Chinese tone drill: one word on screen, its pinyin without tones
 * ("ju jue"), and one column of tone buttons per syllable (jū jú jǔ jù | juē
 * jué juě juè jue). The learner picks one tone per column, the answer is graded
 * syllable by syllable and the word comes back 3–6 rounds later on a miss.
 *
 * Two game modes (selector on the setup screen):
 *   hanzi  the hanzi, the Spanish meaning and the toneless pinyin are visible
 *   ear    nothing but the audio and the tone buttons until the answer
 *
 * Four views:
 *   setup   rounds (10 / 20 / no limit) and the game mode
 *   play    the word, the audio, the per-syllable columns, immediate feedback
 *           (coloured pinyin, hanzi, meaning, sandhi note) and "Siguiente"
 *   done    score and the shared 'chino:lesson_done' event
 *   stats   "Mis tonos": the 20-pair heat map, accuracy per tone and per
 *           syllable position, the most frequent tone confusions and the
 *           3+3 / 不 / 一 notes taken from tone-pairs-data.js
 *
 * The sequencing, the repeat queue, the readings and the stats all come from
 * src/learn/tone-trainer-gen.js (pure, tested on its own); this file only
 * draws and persists. Stats go through src/storage.js under
 * ('progress', 'tone-trainer'); version-1 blobs are migrated on read.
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

const CSS = `
.tt { display: flex; flex-direction: column; gap: var(--gap); }
.tt-lead { margin: 0; }
.tt-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
.tt-choice { min-height: 52px; padding: 0.5rem 0.75rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; touch-action: manipulation; }
.tt-choice[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); font-weight: 600; }
.tt-row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.tt-status { display: flex; flex-wrap: wrap; gap: 1rem; margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.tt-word { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; text-align: center; }
.tt-hanzi { font-family: var(--font-hanzi); font-size: clamp(2rem, 9vw, 2.6rem); line-height: 1.15; margin: 0; }
.tt-gloss { margin: 0; }
.tt-toneless { margin: 0; font-size: var(--fs-md); letter-spacing: 0.06em; color: var(--ink-soft); }
.tt-audio { min-height: 48px; }
.tt-columns { display: grid; gap: 0.45rem; align-items: start; }
.tt-col { display: flex; flex-direction: column; gap: 0.35rem; }
.tt-tone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.1rem; min-height: 52px; padding: 0.3rem 0.15rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: inherit; font: inherit; touch-action: manipulation; }
.tt-tone:disabled { cursor: default; }
.tt-tone-label { font-size: clamp(0.9rem, 3.6vw, 1.2rem); font-weight: 600; line-height: 1.2; }
.tt-tone[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); }
.tt-tone.ok { border-color: var(--ok); background: var(--ok-wash); }
.tt-tone.bad { border-color: var(--danger); background: var(--danger-wash); }
.tt-curve { display: block; width: 70%; max-width: 58px; height: auto; }
.tt-axis { stroke: var(--line); stroke-width: 1.5; }
.tt-line { fill: none; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.tt-line1 { stroke: var(--tone1); }
.tt-line2 { stroke: var(--tone2); }
.tt-line3 { stroke: var(--tone3); }
.tt-line4 { stroke: var(--tone4); }
.tt-line0 { stroke: var(--tone5); }
.tt-feedback { display: flex; flex-direction: column; gap: 0.35rem; padding: 0.6rem 0.75rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--inset); }
.tt-feedback.ok { border-color: var(--ok); }
.tt-feedback.bad { border-color: var(--danger); }
.tt-feedback .btn, .tt-credit .btn { min-height: 48px; }
.tt-verdict { margin: 0; font-weight: 600; }
.tt-answer { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 0.15rem 0.6rem; }
.tt-hanzi.sm { font-size: 1.6rem; }
.tt-syls { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0; }
.tt-syl { padding: 0.15rem 0.45rem; border: 1.5px solid var(--edge); border-radius: var(--r-sm); background: var(--surface); }
.tt-syl.ok { border-color: var(--ok); background: var(--ok-wash); }
.tt-syl.bad { border-color: var(--danger); background: var(--danger-wash); }
.tt-note { margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); }
.tt-credit { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0; font-size: var(--fs-sm); color: var(--ink-soft); }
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
  .tt-columns { max-width: 620px; margin: 0 auto; width: 100%; }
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

/** Small tone curve for one tone button. */
export function toneCurveSvg(tone) {
  return `<svg class="tt-curve" viewBox="0 0 100 44" aria-hidden="true" focusable="false">`
    + `<path class="tt-line tt-line${tone}" d="${tonePath(tone, { x: 6, width: 88, height: 40 })}"></path>`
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

/** Whole-deck pair counters: { answers, correct, accuracy|null }. */
export function totalsOf(stats) {
  return gen.pairTotals(stats);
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

/** A short beep, no asset and no network: the "tic" of a right answer. */
function playTick() {
  const Ctx = typeof window !== 'undefined' ? (window.AudioContext ?? window.webkitAudioContext) : null;
  if (!Ctx) return;
  try {
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    osc.onended = () => ctx.close?.();
  } catch {
    /* a browser without audio is not a reason to fail the answer */
  }
}

const pct = (value) => String(Math.round((value ?? 0) * 100));

/* ------------------------------------------------------------------ data -- */

/**
 * HSK words (1-3, plus 4-6 when they have their own audio file), their Spanish
 * gloss when the locale is `es`, and the audio index. `base` / `fetchJson` are
 * injectable for tests; by default everything comes from the app's own origin
 * (no new external request).
 */
export async function loadTrainerData({ base, fetchJson } = {}) {
  const root = base ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');
  const dataBase = new URL('data/', root);
  const get = fetchJson ?? (async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  });
  const levels = [1, 2, 3, 4, 5, 6];
  const core = [1, 2, 3];
  const optional = (url) => get(url).catch(() => ({ items: [] }));
  const [english, spanish, index] = await Promise.all([
    Promise.all(levels.map((level) => optional(new URL(`hsk/${level}.json`, dataBase).href))),
    getLocale() === 'es'
      ? Promise.all(levels.map((level) => optional(new URL(`es/hsk/${level}.json`, dataBase).href)))
      : Promise.resolve([]),
    optional(new URL('audio/index.json', root).href),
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
    groups: agruparPorPares(items.filter((item) => core.includes(item.level)), esItems),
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
  const added = new Set();
  let view = ctx?.route?.segments?.[1] === 'mis-tonos' ? 'stats' : 'setup';
  let setup = { rounds: 10, mode: 'hanzi' };
  let session = null;
  let round = null;
  let picks = [];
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
    const modeChoice = (value, label, hint) => h('button', {
      type: 'button',
      class: 'tt-choice',
      'aria-pressed': String(setup.mode === value),
      title: hint,
      text: label,
      onclick: () => { setup = { ...setup, mode: value }; draw(); },
    });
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
        h('legend', { text: t('toneTrainer.gameLabel') }),
        h('div', { class: 'tt-choices' },
          modeChoice('hanzi', t('toneTrainer.modeHanzi'), t('toneTrainer.modeHanziHint')),
          modeChoice('ear', t('toneTrainer.modeEar'), t('toneTrainer.modeEarHint'))),
        h('p', { class: 'hint', text: t(setup.mode === 'ear' ? 'toneTrainer.modeEarHint' : 'toneTrainer.modeHanziHint') })),
      h('p', { class: 'tt-note', text: t('toneTrainer.dictionaryNote') }),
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
    if (!data || !data.pool.words.length) {
      notice('toneTrainer.noWords');
      return;
    }
    session = gen.createSession({
      seed: `${Date.now()}-${Math.random()}`,
      mode,
      rounds,
    });
    round = null;
    picks = [];
    result = null;
    streak = 0;
    best = 0;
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
      const step = gen.nextRound(session, { pool: data.pool });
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
    picks = round.tones.map(() => null);
    result = null;
    draw();
    playAudio();
  }

  function pickTone(column, tone) {
    if (!round || result) return;
    picks = picks.map((value, i) => (i === column ? tone : value));
    if (picks.every((value) => value !== null)) answer();
    else draw();
  }

  function answer() {
    if (!round || result) return;
    const outcome = gen.answerRound(session, round, picks, { stats });
    session = outcome.session;
    stats = outcome.stats;
    result = outcome;
    picks = outcome.picks;
    sessionAnswered += 1;
    if (outcome.correct) {
      sessionCorrect += 1;
      streak += 1;
      best = Math.max(best, streak);
      playTick();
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
    // Ending without a single answer is not study: no points, no streak day.
    // `examLevel`, never `level`: a drill is not an HSK level (gamification).
    if (sessionAnswered === 0) return;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('chino:lesson_done', {
        detail: { examLevel: id, lessonId: id, score: sessionCorrect, total: sessionAnswered },
      }));
    }
  }

  function columnButton(column, option) {
    const correctTone = round.tones[column];
    const chosen = picks[column];
    let state = '';
    if (result) {
      if (option.tone === correctTone) state = ' ok';
      else if (option.tone === chosen) state = ' bad';
    }
    const label = setup.mode === 'hanzi' || result ? option.display : toneName(option.tone);
    return h('button', {
      type: 'button',
      class: `tt-tone${state}`,
      'data-column': String(column),
      'data-tone': String(option.tone),
      'aria-pressed': String(chosen === option.tone),
      'aria-label': t('toneTrainer.toneChoice', { syllable: option.display, tone: toneName(option.tone) }),
      disabled: Boolean(result),
      onclick: () => pickTone(column, option.tone),
    },
    h('span', {
      class: `tt-tone-label${option.tone ? ` tone tone${option.tone}` : ''}`,
      text: label,
    }),
    h('span', { class: 'tt-svg', html: toneCurveSvg(option.tone) }));
  }

  function feedbackView() {
    const isAdded = added.has(round.hanzi);
    const chips = round.syllables.map((syllable, i) => {
      const option = round.columns[i].find((entry) => entry.tone === round.tones[i]);
      const state = result?.perSyllable?.[i] ? ' ok' : ' bad';
      return h('span', {
        class: `tt-syl${state}`,
        'data-syllable': String(i + 1),
      },
      h('span', {
        class: `tone tone${round.tones[i]}`,
        text: option?.display ?? syllable.text,
      }));
    });
    const note = (key) => (round.notes.includes(key) ? h('p', { class: 'tt-note', text: t(`toneTrainer.note.${key}`) }) : null);
    return h(
      'div',
      { class: `tt-feedback${result?.correct ? ' ok' : ' bad'}`, role: 'status' },
      h('p', { class: 'tt-verdict', text: t(result?.correct ? 'toneTrainer.correctAll' : 'toneTrainer.wrongSome') }),
      h('div', { class: 'tt-answer' },
        h('span', { class: 'tt-hanzi sm', lang: 'zh-Hans', text: round.hanzi }),
        h('span', { class: 'pinyin', html: pinyinHtml(round.pinyin) })),
      gloss(round) ? h('p', { class: 'tt-gloss', text: gloss(round) }) : null,
      h('p', { class: 'tt-syls' }, ...chips),
      note('33'),
      note('yi'),
      note('bu'),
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
                hanzi: round.hanzi,
                pinyin: round.pinyin,
                pinyinNumeric: round.pinyinNumeric,
                english: round.english ?? round.pinyin,
                source: 'tone-trainer',
              });
              added.add(round.hanzi);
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
          class: 'btn primary tt-next',
          'data-role': 'tt-next',
          text: t(gen.isSessionDone(session) || !round ? 'toneTrainer.seeResult' : 'toneTrainer.next'),
          onclick: serveRound,
        })),
    );
  }

  function playView() {
    if (!round) return h('section', { class: 'tt card' }, h('p', { class: 'hint', text: t('toneTrainer.loading') }));
    const showWord = setup.mode === 'hanzi' && !result;
    const total = session.rounds;
    const columns = round.columns.map((options, column) => h(
      'div',
      { class: 'tt-col', 'data-column': String(column) },
      ...options.map((option) => columnButton(column, option)),
    ));
    return h(
      'section',
      { class: 'tt card' },
      h('p', { class: 'tt-status' },
        h('span', { text: total ? t('toneTrainer.round', { n: session.round, total }) : t('toneTrainer.roundNoLimit', { n: session.round }) }),
        h('span', { text: t('toneTrainer.streak', { n: streak }) })),
      h('div', { class: 'tt-word' },
        showWord ? h('p', { class: 'tt-hanzi', lang: 'zh-Hans', text: round.hanzi }) : null,
        showWord && gloss(round) ? h('p', { class: 'tt-gloss', text: gloss(round) }) : null,
        showWord ? h('p', { class: 'tt-toneless', text: round.toneless }) : null),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn tt-audio',
          text: t('toneTrainer.playAudio'),
          disabled: !canPlay(),
          onclick: () => playAudio(),
        }),
        ttsOk ? h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.slower'), onclick: () => playAudio({ rate: 0.6 }) }) : null,
        total ? null : h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.finish'), onclick: finishSession })),
      result ? null : h('p', { class: 'tt-lead', text: t(setup.mode === 'hanzi' ? 'toneTrainer.chooseTones' : 'toneTrainer.chooseTonesEar') }),
      !canPlay() || audioFailed ? h('p', { class: 'hint', text: t('toneTrainer.audioFailed') }) : null,
      h('div', {
        class: 'tt-columns',
        style: `grid-template-columns: repeat(${round.columns.length}, minmax(0, 1fr))`,
      }, ...columns),
      result ? feedbackView() : null,
      creditView(),
    );
  }

  /** Where the audio comes from, always at the foot of the game card. */
  function creditView() {
    return h('p', { class: 'tt-credit' },
      h('span', { text: t('toneTrainer.audioCredit') }),
      h('a', { href: 'CREDITS.md', target: '_blank', rel: 'noopener', class: 'btn sm', text: t('toneTrainer.viewCredits') }));
  }

  /* --- done --- */
  function doneView() {
    const accuracy = sessionAnswered ? sessionCorrect / sessionAnswered : 0;
    return h(
      'section',
      { class: 'tt card' },
      h('h2', { text: t('toneTrainer.sessionDone') }),
      h('p', { class: 'tt-lead', text: t('toneTrainer.score', { correct: sessionCorrect, total: sessionAnswered }) }),
      h('p', { class: 'tt-status' },
        h('span', { text: t('toneTrainer.sessionAccuracy', { pct: pct(accuracy) }) }),
        h('span', { text: t('toneTrainer.streak', { n: best }) })),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t('toneTrainer.again'),
          onclick: () => startSession(setup.mode, setup.rounds),
        }),
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.myTones'), onclick: () => { view = 'stats'; draw(); } }),
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.changeSetup'), onclick: () => { view = 'setup'; draw(); } })),
    );
  }

  /* --- stats ("Mis tonos") --- */
  function statsView() {
    const total = totalsOf(stats);
    const normal = gen.normalizeStats(stats);
    const confusions = confusionRows(normal);
    const toneConfusions = gen.topToneConfusions(normal, { count: 3 });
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
      h('span', { class: 'tt-heat-pair', text: key }),
      h('span', { class: 'tt-heat-pct', text: accuracy === null ? '—' : `${pct(accuracy)} %` }));
    };
    const toneCell = (row) => h('div', {
      class: 'tt-heat-cell',
      'data-level': heatLevel(row),
      'data-tone': row.key,
    },
    h('span', { class: `tt-heat-pair tone tone${row.key}`, text: toneName(Number(row.key)) }),
    h('span', { class: 'tt-heat-pct', text: row.accuracy === null ? '—' : `${pct(row.accuracy)} %` }));
    const positionCell = (row) => h('div', {
      class: 'tt-heat-cell',
      'data-level': heatLevel(row),
      'data-position': row.key,
    },
    h('span', { class: 'tt-heat-pair', text: t('toneTrainer.positionN', { n: row.key }) }),
    h('span', { class: 'tt-heat-pct', text: row.accuracy === null ? '—' : `${pct(row.accuracy)} %` }));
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
        h('span', { text: t('toneTrainer.totalSyllables', { n: gen.toneRows(normal).reduce((sum, row) => sum + row.attempts, 0) }) }),
        h('span', { text: t('toneTrainer.overallAccuracy', { pct: pct(total.accuracy) }) })),
      h('h3', { text: t('toneTrainer.heatTitle') }),
      h('div', { class: 'tt-heat' }, ...gen.PAIR_KEYS.map(cell)),
      h('p', { class: 'tt-legend' },
        h('span', { 'data-level': 'none', text: t('toneTrainer.heatLegendNone') }),
        h('span', { 'data-level': 'bad', text: t('toneTrainer.heatLegendBad') }),
        h('span', { 'data-level': 'mid', text: t('toneTrainer.heatLegendMid') }),
        h('span', { 'data-level': 'good', text: t('toneTrainer.heatLegendGood') })),
      h('h3', { text: t('toneTrainer.toneTitle') }),
      h('div', { class: 'tt-heat' }, ...gen.toneRows(normal).map(toneCell)),
      h('h3', { text: t('toneTrainer.positionTitle') }),
      h('div', { class: 'tt-heat' }, ...gen.positionRows(normal).map(positionCell)),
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
      h('h3', { text: t('toneTrainer.toneConfusionsTitle') }),
      toneConfusions.length
        ? h('ul', { class: 'tt-list' }, ...toneConfusions.map((row) => h('li', {
          class: 'tt-tone-confusion',
          'data-correct': String(row.correct),
          'data-answered': String(row.answered),
          text: t(row.count === 1 ? 'toneTrainer.toneConfusionRowOne' : 'toneTrainer.toneConfusionRow', {
            right: row.correct,
            said: row.answered,
            n: row.count,
          }),
        })))
        : h('p', { class: 'hint', text: t('toneTrainer.toneConfusionsEmpty') }),
      h('div', { class: 'tt-row' },
        h('button', {
          type: 'button',
          class: 'btn primary',
          text: t('toneTrainer.practiceButton'),
          disabled: !canPlay(),
          onclick: () => startSession(setup.mode, setup.rounds),
        }),
        h('button', { type: 'button', class: 'btn ghost', text: t('toneTrainer.changeSetup'), onclick: () => { view = 'setup'; draw(); } })),
      h('h3', { text: t('toneTrainer.sandhiTitle') }),
      h('ul', { class: 'tt-list' },
        sandhiRow('toneTrainer.sandhi33', sandhi.p33),
        sandhiRow('toneTrainer.sandhiBu', sandhi.bu),
        sandhiRow('toneTrainer.sandhiYi', sandhi.yi)),
    );
  }

  /* --- keyboard: Enter / space moves on after the answer --------------- */
  // The shortcut only fires when the focus is NOT on a control: a focused
  // button, link or input handles Enter itself (hallazgo 5). Listening on the
  // container, never on the whole document, keeps «Añadir al repaso»,
  // «Más despacio», «Terminar» and the credits link usable with the keyboard.
  function onKeydown(event) {
    if (view !== 'play' || !result) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target?.closest?.('button, a, input, select')) return;
    event.preventDefault?.();
    serveRound();
  }

  /** After a repaint, keep the keyboard where it was (columns, then «Siguiente»). */
  function restoreFocus(previous) {
    if (!previous || !container.contains?.(previous)) return;
    if (result) {
      container.querySelector('.tt-next')?.focus?.({ preventScroll: true });
      return;
    }
    const column = picks.findIndex((value) => value === null);
    if (column < 0) return;
    container.querySelectorAll?.('.tt-col')[column]?.querySelector?.('.tt-tone')?.focus?.({ preventScroll: true });
  }

  /* --- shell --- */
  function draw() {
    const focused = typeof document !== 'undefined' ? document.activeElement : null;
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
    if (view === 'play') restoreFocus(focused);
  }

  draw();
  // The listener lives with the screen: the container is cleared on every
  // draw, so it is attached to the host element, not to document.
  container.addEventListener?.('keydown', onKeydown);
  try {
    const [loaded, stored, cards] = await Promise.all([
      loadTrainerData(),
      storage.get(gen.STATS_STORE, gen.STATS_KEY).then((value) => gen.normalizeStats(value)),
      listCards().then((list) => new Set(list.map((card) => card.hanzi).filter(Boolean))).catch(() => new Set()),
    ]);
    data = loaded;
    stats = stored;
    for (const hanzi of cards) added.add(hanzi);
  } catch (err) {
    console.warn('tone-trainer: cannot load the words', err);
    error = String(err?.message ?? err);
  }
  draw();

  return () => {
    container.removeEventListener?.('keydown', onKeydown);
  };
}
