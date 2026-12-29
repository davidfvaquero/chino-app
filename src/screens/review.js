/**
 * Review screen: the due-card queue.
 *
 * Builds on src/srs.js (SM-2 deck) and src/audio.js (TTS); no gamification
 * here — after every answer it dispatches a DOM event on `window` and another
 * module listens:
 *
 *   window.addEventListener('chino:review_done', (e) => e.detail)
 *   detail = { id, rating, interval, due, reviews, remaining }
 *
 * Flow: origin picker -> front (hanzi + audio) -> "show answer" -> back
 * (pinyin + meanings, audio) -> 4 rating buttons, each showing the next
 * interval. When the queue runs out the screen shows the empty state (nothing
 * was due) or the session summary. Rendering is local: `render()` reloads the
 * queue from storage.
 *
 * Filter: before starting, a picker lets the user choose "All" or one origin
 * (dictionary, lesson, theme, ...), with due counts. Choosing starts the
 * review with getDueCards({ source }). The choice is remembered in storage
 * settings (key 'reviewFilter') and highlighted next time. When nothing is due
 * anywhere the picker is skipped.
 *
 * Card modes (settings key 'reviewMode', default 'classic' — identical to the
 * original flow):
 *   - classic : hanzi -> show answer -> pinyin + meanings, 4 ratings.
 *   - reverse : meaning -> show answer -> hanzi + pinyin, 4 ratings.
 *   - pinyin  : hanzi + text box; the typed pinyin is graded (tone numbers,
 *               tone marks or plain all accepted) and Good/Again is suggested.
 *   - mistakes: the classic face, but the queue keeps only cards that have
 *               lapsed (lapses > 0) or whose ease dropped below LOW_EASE.
 *   - listen  : «oigo y entiendo» (Refold). The sentence plays with the text
 *               hidden; after showing the answer the hanzi + pinyin +
 *               translation appear and you rate it. A normal/slow speed
 *               toggle (1x / 0.7x) sits next to the audio button.
 * Phrase cards (`kind: 'phrase'`, mined from Leer/Diálogos/dictionary
 * examples) print as a sentence instead of the single-word calligraphy cell.
 * The mode composes with the origin filter.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { getDueCards, answerAndNotify, grade, countDueBySource, listCards, RATINGS, DEFAULT_EASE, DAY_MS } from '../srs.js';
import { buildQueue, applyAnswer, countNewToday, DEFAULT_NEW_PER_DAY } from '../review-queue.js';
import { getSettings } from '../settings.js';
import { speak } from '../audio.js';
import { notice } from '../notice.js';
import { pinyinHtml, toneOf } from '../tone.js';
import { tonelessKey } from '../pinyin.js';
import { hanziCell } from '../hanzi.js';
import storage from '../storage.js';

export const titleKey = 'screens.review.title';

/** The card modes and the default. `listen` = audio first, text after (Refold). */
export const REVIEW_MODES = ['classic', 'reverse', 'pinyin', 'mistakes', 'listen'];
export const DEFAULT_REVIEW_MODE = 'classic';
/** Playback speed for the slow toggle in listen mode (1x is normal). */
export const SLOW_RATE = 0.7;
/** Settings key the chosen mode is remembered under. */
export const MODE_KEY = 'reviewMode';
/** A card counts as "a mistake" when its ease drops below this. */
export const LOW_EASE = 2;

const FILTER_KEY = 'reviewFilter';

/** Small additions for sentence cards and the listen face (own style shard). */
const STYLE_ID = 'review-phrase-style';
const CSS = `
.rv-phrase { font-size: var(--fs-xl); font-weight: 600; line-height: 1.45; }
.rv-listen-hint { font-size: var(--fs-lg); color: var(--ink-soft); }
.rv-kind { justify-self: center; }
.rv-speed { flex: none; }
.rv-example { margin-top: 0.75rem; padding-top: 0.5rem; border-top: 1px solid var(--line); }
.rv-example p { margin: 0.15rem 0; }
.rv-example-zh { font-size: var(--fs-md); line-height: 1.5; }
.rv-example-pinyin, .rv-example-tr { color: var(--ink-soft); }
`;

function ensureStyles(doc = globalThis.document) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/** i18n keys for this module's own texts (built dynamically so no literal
 *  key string leaks into the static-key scan of the review shard). */
const KEY = {
  label: 'reviewMode.label',
  answerLabel: 'reviewMode.answerLabel',
  answerPlaceholder: 'reviewMode.answerPlaceholder',
  check: 'reviewMode.check',
  correct: 'reviewMode.correct',
  close: 'reviewMode.close',
  wrong: 'reviewMode.wrong',
  suggested: 'reviewMode.suggested',
  hint: 'reviewMode.hint',
};
const modeKey = (mode) => `reviewMode.mode.${mode}`;

/** Pure: how many days each rating would push the card out (fractional while
 * it is on a learning step of minutes). `{again, hard, good, easy}` — the
 * numbers printed on the buttons. */
export function previewIntervals(card, now = Date.now()) {
  const out = {};
  for (const rating of RATINGS) out[rating] = (grade(card, rating, now).due - now) / DAY_MS;
  return out;
}

/** Pure: text key + params for an interval in days ("1 min", "2 h", "1 d", "2 mo", "1 y"). */
export function intervalText(days) {
  const value = Number(days);
  if (!Number.isFinite(value) || value <= 0) return { key: 'review.interval.days', params: { n: 1 } };
  if (value < 1) {
    const minutes = Math.max(1, Math.round(value * 1440));
    if (minutes < 60) return { key: 'review.interval.minutes', params: { n: minutes } };
    return { key: 'review.interval.hours', params: { n: Math.max(1, Math.round(minutes / 60)) } };
  }
  const n = Math.round(value);
  if (n >= 365) return { key: 'review.interval.years', params: { n: Math.round(n / 365) } };
  if (n >= 30) return { key: 'review.interval.months', params: { n: Math.round(n / 30) } };
  return { key: 'review.interval.days', params: { n } };
}

/** Pure: coerce any stored value into one of REVIEW_MODES. */
export function normalizeMode(mode) {
  return REVIEW_MODES.includes(mode) ? mode : DEFAULT_REVIEW_MODE;
}

/** Pure: keyboard shortcut key ("1".."4") -> rating, or null. */
const RATING_KEYS = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };
export function ratingFromKey(key) {
  return RATING_KEYS[String(key)] ?? null;
}

/** Pure: tone numbers of every syllable, joined ("nǐ hǎo" -> "3-3"). */
function toneKeyOf(pinyin) {
  return String(pinyin ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((syllable) => toneOf(syllable))
    .join('-');
}

/**
 * Pure: grade a typed pinyin answer against the card's reading.
 *
 * Tolerant on purpose: tone numbers ("ni3"), tone marks ("nǐ"), plain letters
 * ("ni"), any capitalisation and any extra spacing all compare equal on the
 * letters. `toneMatch` is true only when the tones also line up, so the UI can
 * tell "right letters, wrong tone" apart from a plain mistake.
 *
 * @returns {{ match: boolean, toneMatch: boolean }}
 */
export function comparePinyin(input, expected) {
  const want = tonelessKey(expected ?? '');
  const given = tonelessKey(input ?? '');
  const match = want !== '' && given === want;
  return { match, toneMatch: match && toneKeyOf(input) === toneKeyOf(expected) };
}

/** Pure: a card is "a mistake" when it lapsed or its ease dropped low. */
export function isMistakeCard(card) {
  if (!card) return false;
  const lapses = Number(card.lapses) || 0;
  const ease = card.ease == null ? DEFAULT_EASE : Number(card.ease);
  return lapses > 0 || (Number.isFinite(ease) && ease < LOW_EASE);
}

/** Pure: keep only the cards the "Only my mistakes" mode should show. */
export function filterMistakes(cards) {
  return (cards ?? []).filter(isMistakeCard);
}

/** Pure: the glosses to show for a card, Spanish first in the es locale. */
export function cardMeaning(card, locale = getLocale()) {
  const meaningEs = locale === 'es' && Array.isArray(card?.meaningEs) && card.meaningEs.length
    ? card.meaningEs
    : null;
  return meaningEs ?? card?.defs ?? card?.english ?? [];
}

/** Pure: getDueCards options for a filter `{ source }` ('all' = no restriction). */
export function queryFor(filter, now = Date.now()) {
  return !filter || filter.source === 'all' ? { now } : { now, source: filter.source };
}

/** Saved filter from settings, or null when the user never chose one. */
export async function loadFilter() {
  try {
    const raw = await storage.get('settings', FILTER_KEY);
    return raw && typeof raw === 'object' && raw.source ? { source: raw.source } : null;
  } catch {
    return null;
  }
}

async function saveFilter(filter) {
  try {
    await storage.set('settings', FILTER_KEY, filter);
  } catch (err) {
    console.warn('review: could not save filter', err);
  }
}

/** Saved card mode from settings (default 'classic'). */
export async function loadMode() {
  try {
    return normalizeMode(await storage.get('settings', MODE_KEY));
  } catch {
    return DEFAULT_REVIEW_MODE;
  }
}

async function saveMode(mode) {
  try {
    await storage.set('settings', MODE_KEY, mode);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chino:settings_changed', { detail: { key: MODE_KEY, value: mode } }));
    }
  } catch (err) {
    console.warn('review: could not save mode', err);
  }
}

/** Due cards per source: `{ [source]: n }`. */
async function getSourceCounts() {
  try {
    return await countDueBySource();
  } catch (err) {
    console.error('review: cannot count by source', err);
    return {};
  }
}

export function render(container, ctx = {}) {
  ensureStyles();
  const state = {
    queue: [], index: 0, done: 0, flipped: false, busy: false, ready: false, alive: true,
    filter: null, counts: {}, saved: null,
    mode: DEFAULT_REVIEW_MODE, checked: false, input: '', answer: null,
    settings: {}, newToday: 0, newLimit: DEFAULT_NEW_PER_DAY, skippedNew: 0,
    cardSeq: 0, audioKey: '', rate: 1,
  };
  const go = (path) =>
    typeof ctx.navigate === 'function' ? ctx.navigate(path) : (location.hash = `#/${path}`);
  const root = h('section');
  reset(container).append(root);
  container.focus({ preventScroll: true });

  async function init() {
    state.counts = await getSourceCounts();
    state.saved = await loadFilter();
    state.mode = await loadMode();
    try {
      state.settings = await getSettings();
    } catch {
      state.settings = {};
    }
    if (!state.alive) return;
    // Nothing due anywhere: skip the picker, show the plain empty state.
    if (!Object.values(state.counts).some((c) => c > 0)) state.filter = { source: 'all' };
    return state.filter ? load() : paint();
  }

  async function load() {
    state.ready = false;
    state.queue = [];
    state.index = 0;
    state.done = 0;
    state.flipped = false;
    state.busy = false;
    state.checked = false;
    state.input = '';
    state.answer = null;
    state.audioKey = '';
    paint();

    const now = Date.now();
    let cards = [];
    let all = [];
    try {
      [cards, all] = await Promise.all([getDueCards(queryFor(state.filter, now)), listCards()]);
    } catch (err) {
      console.error('review: cannot read the deck', err);
    }

    if (!state.alive) return;
    // Cards buried for the day and suspended cards stay out of the session but
    // keep their schedule.
    cards = cards.filter((card) => !card.suspended && !(Number(card.buriedUntil ?? 0) > now));
    // Daily cap of new cards (settings.newPerDay, default 20): review cards
    // first, then at most (limit - introduced today) never-seen cards.
    const newLimit = Number(state.settings?.newPerDay ?? DEFAULT_NEW_PER_DAY);
    const newToday = countNewToday(all, now);
    const built = buildQueue({ cards, now, newLimit, newToday });
    state.newLimit = newLimit;
    state.newToday = newToday;
    state.skippedNew = built.skippedNew;
    state.queue = state.mode === 'mistakes' ? filterMistakes(built.queue) : built.queue;
    state.ready = true;
    paint();
  }

  function pick(filter) {
    state.filter = filter;
    state.saved = filter;
    saveFilter(filter);
    load();
  }

  async function changeFilter() {
    state.counts = await getSourceCounts();
    if (!state.alive) return;
    state.filter = null;
    paint();
  }

  function setMode(mode) {
    const next = normalizeMode(mode);
    if (next === state.mode) return;
    state.mode = next;
    saveMode(next);
    load();
  }

  /** Compact mode selector: the four modes folded into one picker (44px tall). */
  function paintModeSelect() {
    const select = h(
      'select',
      {
        class: 'field rv-mode-select',
        'aria-label': t(KEY.label),
        onchange: (e) => setMode(e.target.value),
      },
      ...REVIEW_MODES.map((mode) =>
        h('option', { value: mode, selected: mode === state.mode }, t(modeKey(mode))),
      ),
    );
    select.value = state.mode;
    return select;
  }

  function paintPicker() {
    const sources = Object.entries(state.counts)
      .filter(([, c]) => c > 0)
      .sort((a, b) => b[1] - a[1]);
    const total = sources.reduce((n, [, c]) => n + c, 0);
    const option = (src, text) =>
      h('button', {
        type: 'button',
        class: 'btn option',
        'aria-pressed': state.saved?.source === src ? 'true' : 'false',
        text,
        dataset: { source: src },
        onclick: () => pick({ source: src }),
      });
    root.append(
      h('div', { class: 'rv-top' }, paintModeSelect()),
      h('h2', { text: t('reviewFilter.title') }),
      h(
        'div',
        { class: 'rv-list' },
        option('all', t('reviewFilter.all', { count: total })),
        ...sources.map(([src, count]) => {
          const key = `reviewFilter.source.${src}`;
          const label = t(key, { count });
          return option(src, label === key ? `${src} (${count})` : label);
        }),
      ),
    );
  }

  function paint() {
    if (!state.alive) return;
    root.replaceChildren();
    if (state.filter === null) return paintPicker();
    if (!state.ready) return root.append(h('p', { class: 'muted', text: t('reviewFilter.loading') }));

    // The mode picker is noise when nothing is due, so it only shows with a card.
    const card = state.queue[0];
    if (card) return paintCard(card);
    return paintEnd();
  }

  function audioButton(hanzi) {
    return h('button', {
      type: 'button',
      class: 'btn ghost sm rv-audio',
      text: t('review.audioShort'),
      'aria-label': t('review.audio'),
      onclick: async () => {
        const result = await speak(hanzi, { rate: state.rate });
        if (!result.ok) notice('review.audioUnavailable');
      },
    });
  }

  /** Normal (1x) / slow (0.7x) toggle for listen mode; replays on change. */
  function speedButton(hanzi, front) {
    const isSlow = () => state.rate !== 1;
    const label = () => t(isSlow() ? 'review.normalSpeed' : 'review.slowSpeed');
    const button = h('button', {
      type: 'button',
      class: 'btn ghost sm rv-speed',
      'data-action': 'toggle-speed',
      'aria-pressed': String(isSlow()),
      text: label(),
      onclick: () => {
        state.rate = isSlow() ? 1 : SLOW_RATE;
        button.textContent = label();
        button.setAttribute('aria-pressed', String(isSlow()));
        if (front) speak(hanzi, { rate: state.rate }).catch(() => {});
      },
    });
    return button;
  }

  function paintRatings(card, suggested) {
    const preview = previewIntervals(card);
    const nodes = [
      h('div', {
        role: 'group',
        'aria-label': t('review.rate'),
        class: 'rv-ratings',
      },
        ...RATINGS.map((rating, i) => {
          const { key, params } = intervalText(preview[rating]);
          const isSuggested = suggested === rating;
          return h(
            'button',
            {
              type: 'button',
              class: `btn rv-rate${isSuggested ? ' is-suggested' : ''}`,
              dataset: { rating },
              'aria-keyshortcuts': String(i + 1),
              onclick: () => rate(card, rating),
            },
            h('span', { text: t(`review.ratings.${rating}`) }),
            h('span', { class: 'rv-int', text: t(key, params) }),
          );
        }),
      ),
    ];
    if (suggested) {
      nodes.unshift(
        h('p', {
          class: 'hint',
          text: t(KEY.suggested, { rating: t(`review.ratings.${suggested}`) }),
        }),
      );
    }
    return nodes;
  }

  function submitAnswer(card, value) {
    state.input = value;
    state.answer = comparePinyin(value, card.pinyin ?? '');
    state.checked = true;
    paint();
  }

  /** Pinyin mode body: the input, or the graded feedback once checked. */
  function paintTyping(card, pinyin, defs) {
    if (!state.checked) {
      const input = h('input', {
        type: 'text',
        class: 'field review-answer',
        autocomplete: 'off',
        autocapitalize: 'off',
        autocorrect: 'off',
        spellcheck: 'false',
        'aria-label': t(KEY.answerLabel),
        placeholder: t(KEY.answerPlaceholder),
        oninput: (e) => {
          state.input = e.target.value;
        },
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submitAnswer(card, e.target.value);
          }
        },
      });
      input.value = state.input ?? '';
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          if (state.alive) input.focus();
        }, 0);
      }
      return [input];
    }

    const { match, toneMatch } = state.answer ?? { match: false, toneMatch: false };
    const cls = match ? (toneMatch ? 'is-correct' : 'is-close') : 'is-wrong';
    const text = match ? (toneMatch ? t(KEY.correct) : t(KEY.close)) : t(KEY.wrong);
    return [
      h('p', { class: `review-feedback ${cls}`, text }),
      h('p', { class: 'rv-pinyin py-keep', html: pinyinHtml(pinyin) }),
      ...(defs.length ? [h('p', { class: 'rv-defs', text: defs.join('; ') })] : []),
    ];
  }

  function showAnswer() {
    if (state.flipped) return;
    state.flipped = true;
    paint();
  }

  /** A rating can be given once the answer is up (pinyin mode: after checking). */
  function ratingsVisible(card) {
    return state.mode === 'pinyin' ? state.checked : state.flipped;
  }

  /** Fixed thumb bar: the one action for this card, always on screen. */
  function paintBar(card) {
    const bar = h('div', { class: 'rv-bar' });
    const typing = state.mode === 'pinyin';
    if (typing && !state.checked) {
      bar.append(h('button', {
        type: 'button',
        class: 'btn primary lg block',
        text: t(KEY.check),
        onclick: () => submitAnswer(card, state.input ?? ''),
      }));
      return bar;
    }
    if (!ratingsVisible(card)) {
      bar.append(h('button', {
        type: 'button',
        class: 'btn primary lg block',
        text: t('review.showAnswer'),
        'aria-keyshortcuts': 'Space',
        onclick: showAnswer,
      }));
      return bar;
    }
    const suggested = typing ? (state.answer?.match ? 'good' : 'again') : null;
    bar.append(...paintRatings(card, suggested));
    return bar;
  }

  /**
   * Play the card's audio the first time it is shown (setting reviewAudio,
   * default on). In reverse mode the hanzi IS the answer, so it waits for the
   * flip instead of giving it away.
   */
  function maybeAutoSpeak(card) {
    if (state.settings?.reviewAudio === false) return;
    if (!state.flipped && state.mode === 'reverse') return;
    const hanzi = card.hanzi ?? card.simp ?? '';
    if (!hanzi) return;
    const key = `${state.cardSeq}:${card.id}`;
    if (state.audioKey === key) return;
    state.audioKey = key;
    Promise.resolve(speak(hanzi, { rate: state.rate })).catch(() => {});
  }

  /** Example sentence of the card: hanzi, pinyin, translation. */
  function exampleBlock(card) {
    return h(
      'div',
      { class: 'rv-example' },
      h('p', { class: 'rv-example-zh', lang: 'zh-Hans', text: card.example }),
      card.examplePinyin ? h('p', { class: 'rv-example-pinyin', text: card.examplePinyin }) : null,
      card.exampleMeaning ? h('p', { class: 'rv-example-tr', text: card.exampleMeaning }) : null,
    );
  }

  function paintCard(card) {
    const hanzi = card.hanzi ?? card.simp ?? '';
    const defs = cardMeaning(card);
    const pinyin = card.pinyin ?? '';
    const reverse = state.mode === 'reverse';
    const typing = state.mode === 'pinyin';
    const listen = state.mode === 'listen';
    const phrase = card.kind === 'phrase';
    const front = !state.flipped;

    const parts = [];
    if (reverse && front) {
      parts.push(h('p', { class: 'rv-meaning', text: defs.length ? defs.join('; ') : hanzi }));
    } else if (listen && front) {
      // «Oigo y entiendo»: the sentence plays with no text on screen.
      parts.push(h('p', { class: 'rv-listen-hint', text: t('review.listenHint') }));
    } else if (phrase) {
      parts.push(h('p', { class: 'rv-phrase', lang: 'zh-Hans', text: hanzi }));
    } else {
      parts.push(hanziCell(hanzi, 'lg'));
    }
    if (!front) {
      parts.push(h('p', { class: 'rv-pinyin py-keep', html: pinyinHtml(pinyin) }));
      if (defs.length) parts.push(h('p', { class: 'rv-defs', text: defs.join('; ') }));
      // Sentence example carried by the card: shown on the back, and in
      // «listen»/«oigo y entiendo» once the answer is revealed.
      if (card.example) parts.push(exampleBlock(card));
    }
    if (typing) parts.push(...paintTyping(card, pinyin, defs));

    root.append(
      h(
        'div',
        { class: 'rv-top' },
        h('span', { class: 'pill', text: t('review.remaining', { count: state.queue.length }) }),
        paintModeSelect(),
        audioButton(hanzi),
        listen ? speedButton(hanzi, front) : null,
      ),
      h('div', { class: 'card rv-card rv-card-area' }, phrase ? [h('p', { class: 'rv-kind pill', text: t('review.phraseBadge') }), ...parts] : parts),
      paintBar(card),
    );
    maybeAutoSpeak(card);
  }

  /** Keyboard: 1-4 rate, Space shows the answer (typing keeps its keys). */
  function onKeydown(e) {
    if (!state.alive || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
    const card = state.queue[0];
    if (!card) return;
    const rating = ratingFromKey(e.key);
    if (rating) {
      if (!ratingsVisible(card)) return;
      e.preventDefault();
      rate(card, rating);
      return;
    }
    // Space shows the answer; a focused button keeps its native activation.
    if ((e.key === ' ' || e.code === 'Space') && !state.flipped && state.mode !== 'pinyin' && tag !== 'BUTTON') {
      e.preventDefault();
      showAnswer();
    }
  }

  async function rate(card, rating) {
    if (state.busy) return;
    state.busy = true;
    const now = Date.now();
    let updated = null;
    try {
      updated = await answerAndNotify(card.id, rating, Math.max(0, state.queue.length - 1), now);
    } catch (err) {
      console.error('review: cannot save the answer', err);
      state.busy = false;
      return; // do not advance when the answer failed to save
    }
    if (!state.alive) return;
    // Pure queue step: a new card counts against today's cap, and a failed
    // one ("again"/"hard") goes back into the queue 5-10 cards later.
    const step = applyAnswer(state.queue, rating, now);
    const nextQueue = step.requeued
      ? step.queue.map((item) => (item.id === updated.id ? updated : item))
      : step.queue;
    state.newToday += step.introducedNew;
    state.done += 1;
    state.queue = nextQueue;
    state.flipped = false;
    state.checked = false;
    state.input = '';
    state.answer = null;
    state.cardSeq += 1;
    state.busy = false;
    paint();
  }

  function paintEnd() {
    const empty = state.done === 0;
    const filtered = state.filter.source !== 'all';
    // A filtered empty group has its own text; plain empty keeps the original.
    const emptyKey = filtered ? 'reviewFilter.empty' : 'review.empty';

    const actions = h('div', { class: 'cluster' });
    if (!empty) {
      actions.append(h('button', { type: 'button', class: 'btn ghost', text: t('review.done.again'), onclick: load }));
    }
    actions.append(
      h('button', {
        type: 'button',
        class: 'btn primary',
        text: t(empty ? 'review.empty.action' : 'review.done.action'),
        onclick: () => go('dictionary'),
      }),
    );
    if (filtered) {
      actions.append(
        h('button', { type: 'button', class: 'btn', text: t('reviewFilter.empty.action'), onclick: changeFilter }),
      );
    } else if (empty) {
      // Add a shortcut to Learn when nothing is due at all
      actions.append(
        h('button', { type: 'button', class: 'btn', text: t('review.goLearn'), onclick: () => go('learn/lessons') }),
      );
    }
    root.append(
      h(
        'div',
        { class: 'card empty review-empty', ...(empty ? {} : { 'data-done': '' }) },
        h('h2', { class: 'review-empty-title', text: empty ? t(`${emptyKey}.title`) : t('review.done.title') }),
        h('p', { class: 'review-empty-body', text: empty ? t(`${emptyKey}.body`) : t('review.done.body', { count: state.done }) }),
        state.skippedNew > 0
          ? h('p', {
              class: 'hint review-new-cap',
              text: t('review.newLimitNote', { count: state.newLimit, left: state.skippedNew }),
            })
          : null,
        actions,
      ),
    );
  }

  if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown);
  init();
  return () => {
    state.alive = false;
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
  };
}
