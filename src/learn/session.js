/**
 * session.js — «Sesión de hoy»: `#/learn/session`.
 *
 * One screen, one chained session, opened from the big Home button:
 *
 *   1. review  — the due cards (review-queue: the daily cap of new cards
 *                moves to the following days)
 *   2. new     — five new words of the current HSK level (deterministic by
 *                day), each with audio; finishing adds them to review
 *   3. listen  — one short dialogue of that level: every line with audio and
 *                a "play all"
 *   4. summary — minutes and streak, then back to Home
 *
 * Every block can be skipped. The state is saved in
 * ('progress', `session:YYYY-MM-DD`) after each block, so closing the app and
 * coming back the same day resumes on the first pending block (a new day
 * starts clean). The plan itself (which words, which dialogue) comes from
 * ./session-logic.js, pure and tested; this file only draws and persists.
 *
 * The session does NOT duplicate the guided path: the review queue and the
 * daily cap are src/review-queue.js, the cards are src/srs.js, and the new
 * words / dialogue follow the current level of the Home lesson path.
 *
 * Contract (src/screens/learn.js): `titleKey` + `render(container, ctx)`.
 */
import { t } from '../i18n.js';
import { h } from '../dom.js';
import { speak } from '../audio.js';
import { pinyinHtml } from '../tone.js';
import { hanziCell } from '../hanzi.js';
import { listCards, answerAndNotify, addToReview } from '../srs.js';
import { buildQueue, applyAnswer, countNewToday, DEFAULT_NEW_PER_DAY } from '../review-queue.js';
import { getSettings, DEFAULTS } from '../settings.js';
import { getStats } from '../gamification.js';
import { localDayKey, localDayNumber } from '../day.js';
import { fetchData } from '../data-url.js';
import storage from '../storage.js';
import { loadIndex as loadLessonIndex, getProgress } from './lessons.js';
import { loadIndex as loadDialogueIndex, loadDialogue, filterByLevel } from './dialogues.js';
import * as logic from './session-logic.js';

export const titleKey = 'session.title';

/** HSK levels of the Home path, in order (the current level is the level of
 *  the first unfinished lesson). */
export const LEVELS = ['hsk1', 'hsk2', 'hsk3', 'hsk4'];
/** Dialogue levels (the dialogues only exist for HSK 1-3). */
const DIALOGUE_LEVELS = ['hsk1', 'hsk2', 'hsk3'];
const RATINGS = ['again', 'hard', 'good', 'easy'];

const STYLE_ID = 'session-style';
const CSS = `
.sess { display: grid; gap: var(--gap); }
.sess-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-height: 44px; }
.sess-step { margin: 0; color: var(--ink-soft); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
.sess-card { display: grid; gap: 0.75rem; }
.sess-pinyin { margin: 0; font-size: var(--fs-lg); }
.sess-defs { margin: 0; }
.sess-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.sess-words { display: grid; gap: 0.25rem; }
.sess-word { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 0.75rem; padding: 0.5rem 0; border-bottom: 1px solid var(--line); }
.sess-word:last-child { border-bottom: 0; }
.sess-word-text { display: grid; gap: 0.1rem; min-width: 0; }
.sess-word-text p { margin: 0; overflow-wrap: anywhere; }
.sess-line { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 0.5rem; padding: 0.35rem 0; }
.sess-line-text { display: grid; gap: 0.1rem; min-width: 0; }
.sess-line-text p { margin: 0; }
.sess-zh { font-family: var(--font-hanzi); font-size: var(--fs-lg); }
.sess-summary { display: grid; gap: 0.5rem; }
.sess-summary p { margin: 0; }
`;

/** Inject the session layout CSS into <head> once. */
function ensureStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

const safe = (promise, fallback) => Promise.resolve(promise).catch(() => fallback);
const defsOf = (card) => {
  if (Array.isArray(card?.defs) && card.defs.length) return card.defs;
  if (Array.isArray(card?.english) && card.english.length) return card.english;
  if (typeof card?.english === 'string' && card.english) return [card.english];
  return [];
};

export async function render(container, ctx = {}) {
  const go = (path) => (typeof ctx.navigate === 'function' ? ctx.navigate(path) : (globalThis.location.hash = `#/${path}`));
  if (!container || typeof container.replaceChildren !== 'function') return;
  ensureStyles();

  const day = localDayKey();
  let state = logic.normalizeSession(await safe(storage.get(logic.STORE, logic.sessionKey(day)), null), day);
  if (!state.startedAt) state.startedAt = Date.now();
  const save = () => safe(storage.set(logic.STORE, logic.sessionKey(day), state), null);

  const root = h('div', { class: 'sess', 'data-role': 'session' });
  container.replaceChildren(root);
  let alive = true;
  let busy = false;
  let flipped = false;
  /** Review queue: { list, skipped }. Rebuilt after a reload (same deck, same cap). */
  let queue = null;
  const cache = { settings: null, level: null, words: null, dialogue: null, dialogueLoaded: false };

  /* ------------------------------------------------------------- data -- */

  async function settings() {
    if (!cache.settings) cache.settings = await safe(getSettings(), DEFAULTS);
    return cache.settings;
  }

  /** Level of the first unfinished lesson of the Home path (last level when all done). */
  async function currentLevel() {
    if (cache.level) return cache.level;
    for (const name of LEVELS) {
      const index = await safe(loadLessonIndex(name), null);
      if (!index) continue;
      for (const lesson of index.lessons ?? []) {
        const progress = await safe(getProgress(index.level ?? name, lesson.id), null);
        if (!progress?.completed) return (cache.level = index.level ?? name);
      }
    }
    return (cache.level = LEVELS[LEVELS.length - 1]);
  }

  async function buildReviewQueue() {
    const [cards, config] = await Promise.all([safe(listCards(), []), settings()]);
    const built = buildQueue({
      cards,
      now: Date.now(),
      newLimit: config.newPerDay ?? DEFAULT_NEW_PER_DAY,
      newToday: countNewToday(cards),
    });
    return { list: built.queue, skipped: built.skippedNew };
  }

  async function newWords() {
    if (cache.words) return cache.words;
    const level = await currentLevel();
    const data = await safe(fetchData(`hsk/${String(level).replace('hsk', '')}.json`), null);
    return (cache.words = logic.pickNewWords(data?.items ?? [], localDayNumber()));
  }

  async function listening() {
    if (cache.dialogueLoaded) return cache.dialogue;
    cache.dialogueLoaded = true;
    const level = await currentLevel();
    const index = await safe(loadDialogueIndex(), []);
    const byLevel = DIALOGUE_LEVELS.includes(level) ? filterByLevel(index, level) : [];
    const entry = logic.pickListening(byLevel.length ? byLevel : index, localDayNumber());
    cache.dialogue = entry ? await safe(loadDialogue(entry.id), null) : null;
    return cache.dialogue;
  }

  /* ---------------------------------------------------------- painting -- */

  function settle(block, status = 'done') {
    state = logic.markBlock(state, block, status, Date.now());
    busy = false;
    flipped = false;
    queue = null;
    return save().then(() => paint());
  }

  function headView(block) {
    return h(
      'div',
      { class: 'sess-head' },
      h('p', { class: 'sess-step', text: t('session.step', { n: logic.stepNumber(state), total: 4 }) }),
      block === 'summary'
        ? null
        : h('button', {
            type: 'button',
            class: 'btn ghost sm',
            'data-role': 'session-skip',
            'aria-label': t('session.skipAria', { block: t(`session.block.${block}`) }),
            text: t('session.skip'),
            onclick: () => settle(block, 'skipped'),
          }),
    );
  }

  function audioButton(text, role = 'session-audio') {
    return h('button', {
      type: 'button',
      class: 'btn ghost sm sess-audio',
      'data-role': role,
      'aria-label': t('session.audio'),
      text: '▶',
      onclick: () => safe(speak(text), null),
    });
  }

  function reviewView() {
    const card = queue?.list?.[0];
    if (!card) return [];
    const hanzi = card.hanzi ?? card.simp ?? '';
    const defs = defsOf(card);
    const parts = [
      h('p', { class: 'sess-step', 'data-role': 'session-review-left', text: t('session.review.remaining', { n: queue.list.length }) }),
      hanziCell(hanzi, 'lg'),
    ];
    if (flipped) {
      parts.push(h('p', { class: 'sess-pinyin py-keep', html: pinyinHtml(card.pinyin ?? '') }));
      if (defs.length) parts.push(h('p', { class: 'sess-defs', text: defs.join('; ') }));
    }
    const actions = h(
      'div',
      { class: 'sess-actions' },
      audioButton(hanzi),
      flipped
        ? null
        : h('button', {
            type: 'button',
            class: 'btn primary',
            'data-role': 'session-show',
            text: t('session.review.show'),
            onclick: () => {
              flipped = true;
              paint();
            },
          }),
    );
    if (flipped) {
      actions.append(
        ...RATINGS.map((rating) =>
          h('button', {
            type: 'button',
            class: 'btn',
            'data-rating': rating,
            text: t(`review.ratings.${rating}`),
            onclick: () => rate(rating),
          }),
        ),
      );
    }
    return [h('section', { class: 'card sess-card', 'data-block': 'review' }, h('h2', { text: t('session.block.review') }), ...parts, actions)];
  }

  async function rate(rating) {
    const card = queue?.list?.[0];
    if (!card || busy) return;
    busy = true;
    const now = Date.now();
    let updated = null;
    try {
      updated = await answerAndNotify(card.id, rating, Math.max(0, queue.list.length - 1), now);
    } catch (err) {
      console.error('session: cannot save the answer', err);
      busy = false;
      return; // do not advance when the answer failed to save
    }
    if (!alive) return;
    const step = applyAnswer(queue.list, rating, now);
    queue.list = step.requeued ? step.queue.map((item) => (item.id === updated.id ? updated : item)) : step.queue;
    flipped = false;
    busy = false;
    await paint();
  }

  async function newView() {
    const words = await newWords();
    if (!words.length) return [];
    const done = h('button', {
      type: 'button',
      class: 'btn primary',
      'data-role': 'session-new-done',
      text: t('session.new.done', { count: words.length }),
      onclick: async () => {
        done.disabled = true;
        for (const word of words) {
          await safe(
            addToReview({
              hanzi: word.hanzi,
              trad: word.trad,
              pinyin: word.pinyin,
              pinyinNumeric: word.pinyinNumeric,
              english: word.english,
              source: 'session',
            }),
            null,
          );
        }
        await settle('new', 'done');
      },
    });
    return [
      h(
        'section',
        { class: 'card sess-card', 'data-block': 'new' },
        h('h2', { text: t('session.new.title', { count: words.length }) }),
        h(
          'div',
          { class: 'sess-words' },
          ...words.map((word) =>
            h(
              'div',
              { class: 'sess-word' },
              hanziCell(word.hanzi, 'sm'),
              h(
                'div',
                { class: 'sess-word-text' },
                h('p', { class: 'py-keep', html: pinyinHtml(word.pinyin ?? '') }),
                h('p', { class: 'muted', text: word.english ?? '' }),
              ),
              audioButton(word.hanzi, 'session-word-audio'),
            ),
          ),
        ),
        h('div', { class: 'sess-actions' }, done),
      ),
    ];
  }

  async function listenView() {
    const dialogue = await listening();
    if (!dialogue || !dialogue.lines.length) return [];
    let playing = false;
    const playAll = h('button', {
      type: 'button',
      class: 'btn',
      'data-role': 'session-play-all',
      text: t('session.listen.playAll'),
      onclick: async () => {
        if (playing) return;
        playing = true;
        for (const line of dialogue.lines) {
          await safe(speak(line.zh), null);
          if (!alive) return;
        }
        playing = false;
      },
    });
    const done = h('button', {
      type: 'button',
      class: 'btn primary',
      'data-role': 'session-listen-done',
      text: t('session.listen.done'),
      onclick: () => settle('listen', 'done'),
    });
    return [
      h(
        'section',
        { class: 'card sess-card', 'data-block': 'listen' },
        h('h2', { text: dialogue.title || t('session.block.listen') }),
        h(
          'div',
          { class: 'sess-words' },
          ...dialogue.lines.map((line, i) =>
            h(
              'div',
              { class: 'sess-line' },
              h('span', { class: 'pill', text: line.speaker || String(i + 1) }),
              h(
                'div',
                { class: 'sess-line-text' },
                h('p', { class: 'sess-zh', lang: 'zh-Hans', text: line.zh }),
                h('p', { class: 'py-keep', html: pinyinHtml(line.pinyin ?? '') }),
                h('p', { class: 'muted', text: line.en ?? '' }),
              ),
              audioButton(line.zh, 'session-line-audio'),
            ),
          ),
        ),
        h('div', { class: 'sess-actions' }, playAll, done),
      ),
    ];
  }

  async function summaryView() {
    const stats = await safe(getStats(), {});
    const info = logic.summary(state, Date.now());
    const streak = stats?.streak ?? 0;
    return [
      h(
        'section',
        { class: 'card sess-summary', 'data-block': 'summary' },
        h('h2', { text: t('session.summary.title') }),
        h('p', {
          'data-role': 'session-minutes',
          text: t(`session.summary.minutes.${info.minutes === 1 ? 'one' : 'other'}`, { n: info.minutes }),
        }),
        h('p', {
          'data-role': 'session-streak',
          text: t(`session.summary.streak.${streak === 1 ? 'one' : 'other'}`, { n: streak }),
        }),
        info.skipped.length
          ? h('p', {
              class: 'muted',
              text: t('session.summary.skipped', {
                list: info.skipped.map((block) => t(`session.block.${block}`)).join(', '),
              }),
            })
          : null,
        h('button', {
          type: 'button',
          class: 'btn primary lg block',
          'data-role': 'session-home',
          text: t('session.summary.home'),
          onclick: () => go('home'),
        }),
      ),
    ];
  }

  async function paint() {
    if (!alive) return;
    let block = logic.nextBlock(state);
    // An empty review or an empty word list is not a wall: the block counts as
    // done and the session moves on (the step is never skipped silently, the
    // summary lists only the ones the user skipped).
    if (block === 'review' && !queue) queue = await buildReviewQueue();
    if (block === 'review' && !queue.list.length) {
      state = logic.markBlock(state, 'review', 'done');
      await save();
      block = logic.nextBlock(state);
    }
    if (block === 'new' && !(await newWords()).length) {
      state = logic.markBlock(state, 'new', 'done');
      await save();
      block = logic.nextBlock(state);
    }
    if (block === 'listen' && !(await listening())) {
      state = logic.markBlock(state, 'listen', 'done');
      await save();
      block = logic.nextBlock(state);
    }
    if (!alive) return;
    const body =
      block === 'review'
        ? reviewView()
        : block === 'new'
          ? await newView()
          : block === 'listen'
            ? await listenView()
            : await summaryView();
    root.replaceChildren(headView(block), ...body);
    container.focus?.({ preventScroll: true });
  }

  await paint();
  return () => {
    alive = false;
  };
}
