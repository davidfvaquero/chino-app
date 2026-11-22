/**
 * HSK vocabulary — `#/learn/hsk-lists`.
 *
 * Browses the HSK 3.0 word lists (public/data/hsk30/) one level at a time:
 * level chips 1-6 and 7-9, a search box, big hanzi, pinyin (obeys the global
 * pinyin switch), the meaning in the UI language (Spanish from the dictionary's
 * on-demand translations, English otherwise), audio and "add to review" per
 * word, plus "add the whole level" in confirmed batches of 50.
 *
 * Only the opened level is fetched; switching back is instant (module cache in
 * src/hsk-levels.js). Rows are paged 50 at a time, so level 7-9 (5.5k words)
 * stays light. Lessons are untouched: they still follow HSK 2.0 (see the help
 * line on screen).
 *
 * Contract: `titleKey` + `render(container, ctx)` (see src/screens/learn.js).
 * Every string comes from t('hskLists.*') — src/locales/{en,es}.d/hsk-lists.json.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { pinyinToggle } from '../settings.js';
import { speak } from '../audio.js';
import { pinyinHtml } from '../tone.js';
import { addToReview, listCards } from '../srs.js';
import { lookup, distinctDefs } from '../dictionary.js';
import {
  HSK30_LEVELS,
  PAGE_SIZE,
  loadLevel,
  filterWords,
  pageOf,
  addBatch,
} from '../hsk-levels.js';

export const titleKey = 'hskLists.title';

/** Version shown by this screen: the official HSK 3.0 lists. */
const VERSION = '3.0';

const STYLE_ID = 'hsk-lists-style';
const CSS = `
.hsk-tools { display: grid; gap: var(--gap); margin-bottom: var(--gap); }
.hsk-levels { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.hsk-help { margin: 0; }
.hsk-list { margin-top: var(--gap); }
.hsk-row { padding: 0.9rem 0; }
.hsk-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.25rem 0.75rem; }
.hsk-hanzi { font-family: var(--font-hanzi); font-size: 2.25rem; line-height: 1.2; }
.hsk-row .hsk-pinyin { margin: 0; font-size: var(--fs-md); }
.hsk-meaning { margin: 0.25rem 0 0; line-height: 1.4; }
.hsk-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; }
.hsk-more { margin-top: var(--gap); }
.hsk-confirm { display: grid; gap: 0.5rem; margin: var(--gap) 0; padding: 1rem; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); }
.hsk-confirm-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

/** hanzi -> Promise<string>: first Spanish definition, or '' when none. */
const spanishCache = new Map();

function spanishMeaning(hanzi) {
  let pending = spanishCache.get(hanzi);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => lookup(hanzi, { spanish: true }))
      .then((entry) => (entry ? distinctDefs(entry.defsEs ?? [], 1)[0] ?? '' : ''))
      .catch(() => '');
    spanishCache.set(hanzi, pending);
  }
  return pending;
}

/** Hanzi currently in the review deck, for the "added" state of every row. */
async function deckHanzi() {
  try {
    return new Set((await listCards()).map((card) => card.hanzi ?? card.simp).filter(Boolean));
  } catch (err) {
    console.error('hsk-lists: cannot read the deck', err);
    return new Set();
  }
}

export async function render(container, ctx) {
  ensureStyles();
  const es = () => getLocale() === 'es';
  const state = {
    level: '1',
    items: [],
    query: '',
    shown: PAGE_SIZE,
    added: await deckHanzi(),
    alive: true,
    requestId: 0,
  };

  const levelChips = h('div', { class: 'hsk-levels', role: 'group', 'aria-label': t('hskLists.title') });
  const addAll = h('button', { type: 'button', class: 'btn sm', text: t('hskLists.addAll', { count: 0 }) });
  const search = h('input', {
    type: 'search',
    class: 'field',
    name: 'q',
    autocomplete: 'off',
    'aria-label': t('hskLists.searchLabel'),
    placeholder: t('hskLists.searchPlaceholder'),
  });
  const status = h('p', { class: 'pill', role: 'status', 'aria-live': 'polite' });
  const list = h('ul', { class: 'list hsk-list' });
  const more = h('div', { class: 'hsk-more' });
  const confirmBox = h('div', { class: 'hsk-confirm', hidden: true });

  const section = h(
    'section',
    { class: 'hsk' },
    h('div', { class: 'hsk-tools' }, h('div', { class: 'cluster' }, pinyinToggle(), addAll), levelChips, search),
    h('p', { class: 'hint hsk-help', text: t('hskLists.help') }),
    status,
    confirmBox,
    list,
    more,
  );
  reset(container).append(section);
  container.focus({ preventScroll: true });

  const setState = (name) => {
    container.dataset.state = name;
  };

  function blankConfirm() {
    confirmBox.hidden = true;
    confirmBox.replaceChildren();
  }

  function remainingInLevel() {
    return state.items.filter((word) => !state.added.has(word.hanzi)).length;
  }

  function syncAddAll() {
    const remaining = remainingInLevel();
    addAll.disabled = remaining === 0;
    addAll.textContent = t('hskLists.addAll', { count: remaining });
  }

  function levelChip(level) {
    const chip = h('button', {
      type: 'button',
      class: 'chip',
      'data-level': level,
      'aria-pressed': String(level === state.level),
      'aria-label': t('hskLists.levelChip', { level }),
      text: level,
      onclick: () => {
        if (level === state.level) return;
        state.level = level;
        state.query = '';
        search.value = '';
        state.shown = PAGE_SIZE;
        blankConfirm();
        for (const other of levelChips.children) {
          other.setAttribute('aria-pressed', String(other.dataset.level === level));
        }
        load();
      },
    });
    return chip;
  }

  for (const level of HSK30_LEVELS) levelChips.append(levelChip(level));

  function wordRow(word) {
    const meaning = h('p', { class: 'hsk-meaning', text: word.english ?? '' });
    if (es()) {
      spanishMeaning(word.hanzi).then((text) => {
        if (text && meaning.isConnected) meaning.textContent = text;
      });
    }

    const audio = h('button', {
      type: 'button',
      class: 'btn ghost sm',
      text: t('hskLists.audio'),
      'aria-label': t('hskLists.audioFor', { hanzi: word.hanzi }),
      onclick: async () => {
        const result = await speak(word.hanzi);
        if (!result.ok) status.textContent = t('hskLists.audioUnavailable');
      },
    });

    const isAdded = state.added.has(word.hanzi);
    const add = h('button', {
      type: 'button',
      class: 'btn sm hsk-add',
      text: t(isAdded ? 'hskLists.added' : 'hskLists.addToReview'),
      disabled: isAdded,
      'data-added': String(isAdded),
      onclick: async () => {
        add.disabled = true;
        try {
          await addToReview({
            hanzi: word.hanzi,
            trad: word.trad,
            pinyin: word.pinyin,
            pinyinNumeric: word.pinyinNumeric,
            english: word.english,
            source: 'hsk30',
            sourceDetail: `hsk30-${word.level}`,
          });
          state.added.add(word.hanzi);
          add.textContent = t('hskLists.added');
          add.dataset.added = 'true';
          syncAddAll();
        } catch (err) {
          console.error('hsk-lists: add to review failed', err);
          add.disabled = false;
          status.textContent = t('hskLists.addError');
        }
      },
    });

    return h(
      'li',
      { class: 'list-row hsk-row', 'data-hanzi': word.hanzi },
      h(
        'div',
        { class: 'hsk-head' },
        h('span', { class: 'hsk-hanzi', lang: 'zh-Hans', text: word.hanzi }),
        h('p', { class: 'hsk-pinyin pinyin', html: pinyinHtml(word.pinyin ?? '') }),
      ),
      meaning,
      h('div', { class: 'hsk-actions' }, audio, add),
    );
  }

  function renderRows() {
    const filtered = filterWords(state.items, state.query);
    const page = pageOf(filtered, state.shown);
    list.replaceChildren(...page.map(wordRow));
    status.textContent = t('hskLists.count', { count: filtered.length });

    const hidden = filtered.length - page.length;
    more.replaceChildren(
      ...(hidden > 0
        ? [
            h('button', {
              type: 'button',
              class: 'btn ghost sm',
              text: t('hskLists.showMore', { count: Math.min(PAGE_SIZE, hidden) }),
              onclick: () => {
                state.shown += PAGE_SIZE;
                renderRows();
              },
            }),
          ]
        : []),
    );
    syncAddAll();
    setState(filtered.length ? 'list' : 'empty');
  }

  function askAddLevel() {
    const remaining = remainingInLevel();
    if (!remaining) {
      status.textContent = t('hskLists.addAllNone');
      return;
    }
    const batch = addBatch(state.items, state.added);
    const count = batch.length;
    const yes = h('button', {
      type: 'button',
      class: 'btn primary sm',
      text: t('hskLists.addAllYes', { count }),
      onclick: async () => {
        yes.disabled = true;
        try {
          let created = 0;
          for (const word of batch) {
            const result = await addToReview({
              hanzi: word.hanzi,
              trad: word.trad,
              pinyin: word.pinyin,
              pinyinNumeric: word.pinyinNumeric,
              english: word.english,
              source: 'hsk30',
              sourceDetail: `hsk30-${word.level}`,
            });
            state.added.add(word.hanzi);
            if (result.created) created += 1;
          }
          blankConfirm();
          status.textContent = created
            ? t('hskLists.addAllDone', { count: created })
            : t('hskLists.addAllNone');
          renderRows();
        } catch (err) {
          console.error('hsk-lists: add level to review failed', err);
          yes.disabled = false;
          status.textContent = t('hskLists.addError');
        }
      },
    });
    confirmBox.replaceChildren(
      h('p', { text: t('hskLists.addAllConfirm', { count }) }),
      h(
        'div',
        { class: 'hsk-confirm-actions' },
        yes,
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          text: t('hskLists.cancel'),
          onclick: () => {
            blankConfirm();
            setState('list');
          },
        }),
      ),
    );
    confirmBox.hidden = false;
    yes.focus();
  }

  addAll.addEventListener('click', askAddLevel);

  async function load() {
    const request = (state.requestId += 1);
    setState('loading');
    status.textContent = t('hskLists.loading', { level: state.level });
    list.replaceChildren();
    more.replaceChildren();
    addAll.disabled = true;
    blankConfirm();
    let items;
    try {
      items = await loadLevel(VERSION, state.level);
    } catch (err) {
      if (!state.alive || request !== state.requestId) return;
      console.error('hsk-lists: level load failed', err);
      setState('error');
      status.textContent = t('hskLists.error');
      return;
    }
    if (!state.alive || request !== state.requestId) return;
    state.items = items;
    renderRows();
  }

  search.addEventListener('input', () => {
    state.query = search.value.trim();
    state.shown = PAGE_SIZE;
    renderRows();
    if (!state.query && state.items.length) status.textContent = t('hskLists.count', { count: state.items.length });
  });

  await load();

  return () => {
    state.alive = false;
  };
}