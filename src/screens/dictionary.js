/**
 * Dictionary screen — search CC-CEDICT (src/dictionary.js) and send words to
 * the review deck (src/srs.js). Audio via src/audio.js.
 *
 * Contract: `titleKey` + `render(container, ctx)` (see src/main.js). No literal
 * UI text: every string comes from t() with a dict.* key
 * (src/locales/en.d/dict.json).
 *
 * Testability hooks on the container element:
 *   container.dataset.state  = 'empty' | 'loading' | 'none' | 'results' | 'error'
 *   .dict-row[data-id]       one per result, data-added="true" when in the deck
 *   .dict-add[data-added]    the "Add to review" button
 *   .dict-examples           <details> per row; lazy-loads the word's Tatoeba
 *                            shard on first open (Cargando… / Sin ejemplos)
 *   .dict-hsk                "HSK 3.0 · level N (· before HSK M | · new in 3.0)";
 *                            the level list is fetched lazily, one level at a time
 *   .dict-level-filter       results filter, its options follow settings.hskVersion
 *   .dict-decompose          "Ver sus hanzis" link to #/learn/palabra?q=<word>
 *                            (only words of 2+ hanzis, the word of the day included)
 *   .dict-wotd-char          one chip per hanzi of the word of the day, same link
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { href } from '../router.js';
import { search, distinctDefs, examplesFor, highlightWord, exampleTranslation } from '../dictionary.js';
import { addPhrase, addToReview, listCards, createIdentity, MAX_NEW_PHRASES_PER_DAY } from '../srs.js';
import { speak, isTtsAvailable } from '../audio.js';
import { hasSpanishTranslation } from '../phrase.js';
import { pinyinHtml } from '../tone.js';
import { fetchData } from '../data-url.js';
import storage from '../storage.js';
import { getSettings } from '../settings.js';
import { levelsFor, lookupTag, hskLabelParts } from '../hsk-levels.js';
import { localDayNumber } from '../day.js';
import { isWrittenToday, WRITTEN_TODAY_KEY } from '../learn/palabra-logic.js';
import { reviewEntryFrom } from '../reading/model.js';

export const titleKey = 'screens.dictionary.title';

/** Wait this long after the last keystroke before searching. */
export const DEBOUNCE_MS = 250;
/** Max results shown for one query. */
export const RESULT_LIMIT = 20;

/** Storage key for recent searches. */
const RECENT_KEY = 'recentSearches';
/** Max recent searches to keep. */
const RECENT_MAX = 8;

/** Layout-only CSS for the per-word "Examples" disclosure (reuses shell vars). */
const STYLE_ID = 'dict-examples-style';
const CSS = `
.dict-examples { margin-top: 0.35rem; }
.dict-examples > summary { display: flex; align-items: center; min-height: 44px; cursor: pointer; color: var(--accent); font-weight: 600; }
.dict-examples-body { padding-top: 0.35rem; }
.dict-examples-list { display: grid; gap: 0.75rem; margin: 0; padding: 0; list-style: none; }
.dict-example { display: grid; gap: 0.15rem; }
.dict-example-zh { margin: 0; font-size: var(--fs-md); line-height: 1.5; }
.dict-example-hit { font-weight: 700; text-decoration: underline; text-underline-offset: 2px; }
.dict-example-pinyin { margin: 0; color: var(--ink-soft); }
.dict-example-tr { margin: 0; color: var(--ink-soft); line-height: 1.4; }
.dict-example-lang { margin-inline-end: 0.25rem; font-size: var(--fs-sm); }
.dict-example-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.15rem; }
.dict-examples-attribution { margin: 0.5rem 0 0; }
.dict-decompose, .dict-write { text-decoration: none; }
.dict-wotd-chars { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem; margin-top: 0.5rem; }
.dict-wotd-char { font-family: var(--font-hanzi); font-size: 1.6rem; text-decoration: none; }
.dict-wotd-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem; }
.dict-wotd-actions > * { flex: 1 1 10rem; justify-content: center; }
.dict-wotd-written { margin-top: 0.75rem; }
.dict-other-word { margin-top: 0.5rem; }
`;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.append(style);
}

/** HSK levels whose Spanish word lists carry a gloss per hanzi. */
const GLOSS_LEVELS = [1, 2, 3];
/** hanzi -> Spanish gloss, loaded once per session (only when the UI is es). */
let glossMap = null;

/** Spanish glosses already translated in the HSK word lists (data/es/hsk). */
function loadGlosses() {
  if (!glossMap) {
    glossMap = Promise.all(
      GLOSS_LEVELS.map((level) => fetchData(`hsk/${level}.json`).catch(() => null)),
    ).then((lists) => {
      const map = new Map();
      for (const list of lists) {
        for (const word of list?.items ?? []) {
          if (word?.hanzi && word?.english) map.set(word.hanzi, word.english);
        }
      }
      return map;
    });
  }
  return glossMap;
}

/**
 * The deck's one identity rule over the cards already stored, so a result that
 * is in the deck by content (same hanzi + reading, however the pinyin is
 * spaced) renders as "added", not only one with the same id.
 */
async function deckIdentity() {
  try {
    return createIdentity(await listCards());
  } catch (err) {
    console.error('dictionary: cannot read the deck', err);
    return createIdentity([]);
  }
}

/** Load recent searches from storage. */
async function loadRecentSearches() {
  try {
    const recent = await storage.get('settings', RECENT_KEY);
    return Array.isArray(recent) ? recent : [];
  } catch {
    return [];
  }
}

/** Save recent searches to storage. */
async function saveRecentSearches(recent) {
  try {
    await storage.set('settings', RECENT_KEY, recent);
  } catch (err) {
    console.warn('dictionary: could not save recent searches', err);
  }
}

/** Add a search to recent searches (dedupe, max 8). */
async function addRecentSearch(query) {
  if (!query || !query.trim()) return;
  const recent = await loadRecentSearches();
  const trimmed = query.trim();
  // Remove duplicates (case-insensitive)
  const filtered = recent.filter((r) => r.toLowerCase() !== trimmed.toLowerCase());
  filtered.unshift(trimmed);
  if (filtered.length > RECENT_MAX) filtered.length = RECENT_MAX;
  await saveRecentSearches(filtered);
}

/** Remove a search from recent searches. */
async function removeRecentSearch(query) {
  const recent = await loadRecentSearches();
  const filtered = recent.filter((r) => r !== query);
  await saveRecentSearches(filtered);
}

/** Clear all recent searches. */
async function clearRecentSearches() {
  await saveRecentSearches([]);
}

/** Get the "word of the day" from HSK 1 (deterministic per day; `offset` = another word). */
async function getWordOfTheDay(offset = 0) {
  try {
    const list = await fetchData('hsk/1.json');
    const items = list?.items ?? [];
    if (!items.length) return null;
    // Use date-based seed for consistent "word of the day"
    const today = new Date();
    const dayOfYear = Math.floor((today - new Date(today.getFullYear(), 0, 0)) / 86400000);
    const idx = (dayOfYear + Math.max(0, Number(offset) || 0)) % items.length;
    return items[idx];
  } catch {
    return null;
  }
}

/** `#/learn/palabra` with the word (or one hanzi) already loaded. */
export function palabraHref(text) {
  return `${href('learn/palabra')}?q=${encodeURIComponent(text)}`;
}

/**
 * «Ver sus hanzis»: a plain link, so the router opens «Descomponer una palabra»
 * with the word loaded and the browser's back button returns to the dictionary.
 * Only a word of 2+ hanzis can be broken down (one hanzi is already its card),
 * so a single hanzi gets no control at all.
 */
export function decomposeControl(hanzi, className = 'btn sm') {
  const chars = [...String(hanzi ?? '')].filter((char) => char.trim());
  if (chars.length < 2) return null;
  return h('a', {
    class: `${className} dict-decompose`,
    href: palabraHref(hanzi),
    'data-role': 'dict-decompose',
    'data-hanzi': hanzi,
    'aria-label': t('dict.decomposeFor', { hanzi }),
    text: t('dict.decompose'),
  });
}

/** One tappable chip per hanzi of the word of the day: opens that hanzi's card. */
export function hanziChips(word) {
  const chars = [...String(word ?? '')].filter((char) => char.trim());
  return h(
    'div',
    { class: 'dict-wotd-chars', 'data-role': 'dict-wotd-chars' },
    ...chars.map((char) => h('a', {
      class: 'chip dict-wotd-char',
      href: palabraHref(char),
      lang: 'zh-Hans',
      'data-hanzi': char,
      'aria-label': t('dict.hanziCard', { char }),
      text: char,
    })),
  );
}

/**
 * «Escribir sus hanzis»: opens «Descomponer una palabra» already in the writing
 * walkthrough (`&write=1`), so the first hanzi is ready to write — no
 * intermediate button. Same 2+ hanzi rule as `decomposeControl`.
 */
export function writeControl(hanzi, className = 'btn') {
  const chars = [...String(hanzi ?? '')].filter((char) => char.trim());
  if (chars.length < 2) return null;
  return h('a', {
    class: `${className} dict-write`,
    href: `${palabraHref(hanzi)}&write=1`,
    'data-role': 'dict-write',
    'data-hanzi': hanzi,
    'aria-label': t('dict.writeFor', { hanzi }),
    text: t('dict.writeHanzis'),
  });
}

export async function render(container, ctx = {}) {
  ensureStyles();
  const { hskVersion = '3.0' } = await getSettings();
  const state = { seq: 0, timer: null, alive: true, chosenLevel: '', rowLevels: [], wotdOffset: 0 };

  const input = h('input', {
    type: 'search',
    class: 'field',
    name: 'q',
    autocomplete: 'off',
    'aria-label': t('dict.searchLabel'),
    placeholder: t('dict.placeholder'),
  });
  const status = h('p', {
    class: 'pill dict-status',
    role: 'status',
    'aria-live': 'polite',
    hidden: true,
  });
  const list = h('ul', { class: 'dict-results', 'aria-label': t('dict.results') });
  // One small note per results screen (never per row) when Spanish shows.
  const note = h('p', { class: 'hint dict-note', hidden: true, text: t('dict.machineTranslation') });
  note.append(' ', h('a', {
    class: 'licence-link',
    href: 'data/es/dict/LICENSE.md',
    target: '_blank',
    rel: 'noopener noreferrer',
    text: t('dict.licenceName'),
  }));
  const form = h(
    'form',
    {
      class: 'dict-search',
      onsubmit: (event) => {
        event.preventDefault();
        clearTimeout(state.timer);
        run(input.value.trim());
      },
    },
    input,
  );

  // HSK level filter for the results list (chips would compete with the
  // per-row label; a select stays one 48 px control). Options follow the
  // version chosen in Settings.
  const levelFilter = h(
    'select',
    {
      class: 'field dict-level-filter',
      hidden: true,
      'aria-label': t('dict.levelFilter'),
      onchange: async () => {
        state.chosenLevel = levelFilter.value;
        await Promise.all(state.rowLevels);
        applyLevelFilter();
      },
    },
    h('option', { value: '', text: t('dict.levelAll') }),
    ...levelsFor(hskVersion).map((level) => h('option', { value: level, text: level })),
  );

  reset(container).append(h('section', { class: 'dict' }, form, levelFilter, status, note, list));
  container.focus({ preventScroll: true });

  const setState = (name) => {
    container.dataset.state = name;
  };
  const setStatus = (key, params) => {
    status.textContent = key ? t(key, params) : '';
    status.hidden = !key;
  };

  /**
   * The per-word "Examples" disclosure. The shard is fetched on first open only
   * (never on search), shows "Cargando…", and degrades to "Sin ejemplos" on an
   * empty word or any failure — offline without cache included.
   */
  function examplesBlock(word) {
    const body = h('div', { class: 'dict-examples-body' });
    const details = h('details', { class: 'dict-examples' }, h('summary', { text: t('dict.examples') }), body);
    let loaded = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loaded) return;
      loaded = true;
      body.replaceChildren(h('p', { class: 'hint', text: t('dict.examplesLoading') }));
      let list = [];
      try {
        list = await examplesFor(word);
      } catch {
        list = []; // silent: offline with no cache, or a missing shard
      }
      if (!list.length) {
        body.replaceChildren(h('p', { class: 'hint', text: t('dict.examplesNone') }));
        return;
      }
      body.replaceChildren(
        h('ul', { class: 'dict-examples-list' }, ...list.map((s) => exampleItem(s, word, setStatus))),
        h(
          'p',
          { class: 'hint dict-examples-attribution' },
          t('dict.examplesAttribution'),
          ' ',
          h('a', {
            class: 'licence-link',
            href: 'CREDITS.md',
            target: '_blank',
            rel: 'noopener noreferrer',
            text: t('dict.examplesCredits'),
          }),
        ),
      );
    });
    return details;
  }

  /**
   * One result row: hanzi (simp/trad), pinyin, meanings, audio, strokes, add.
   * `deckEntry` is the SAME entry the add button writes (`reviewEntryFrom`),
   * built once by the caller: the row asks the deck "already there?" with it
   * too, so the question and the write can never disagree (N6: 好 hào was
   * "added" only because the search result carried no `pinyin` for the rule).
   */
  function row(entry, deckEntry, isAdded, gloss = '') {
    const hanzi = entry.simp || entry.trad || '';
    const audio = h('button', {
      type: 'button',
      class: 'btn ghost sm dict-audio',
      text: t('dict.audio'),
      'aria-label': t('dict.audioFor', { hanzi }),
      onclick: async () => {
        const result = await speak(hanzi);
        if (!result.ok) {
          setStatus(result.reason === 'empty' ? 'dict.audioEmpty' : 'dict.audioUnavailable');
        }
      },
    });

    const add = h('button', {
      type: 'button',
      class: 'btn sm dict-add',
      text: t(isAdded ? 'dict.added' : 'dict.addToReview'),
      disabled: isAdded,
      'data-added': String(Boolean(isAdded)),
      onclick: async () => {
        add.disabled = true;
        try {
          await addToReview(deckEntry);
          add.textContent = t('dict.added');
          add.dataset.added = 'true';
          node.dataset.added = 'true';
          setStatus('dict.addedToReview', { hanzi });
        } catch (err) {
          console.error('dictionary: add to review failed', err);
          add.disabled = false;
          setStatus('dict.addError');
        }
      },
    });

    const strokes = [...hanzi].map((char) =>
      h('a', {
        class: 'dict-strokes',
        href: href(`learn/strokes/${encodeURIComponent(char)}`),
        'data-hanzi': char,
        'aria-label': t('dict.strokesFor', { char }),
        text: char,
      }),
    );

    const es = getLocale() === 'es';
    const defsEs = es && Array.isArray(entry.defsEs) ? distinctDefs(entry.defsEs) : [];
    const defs = distinctDefs(entry.defs);
    // HSK tag: filled in when the (lazy) level lists answer. Kept out of the
    // way until then so a slow list never holds up the search results.
    const hskLabel = h('p', { class: 'hint dict-hsk', hidden: true });

    // Spanish definitions first; the English original stays behind a discreet
    // per-entry toggle. A shard without a translation shows the English as before.
    let defsBlock;
    if (defsEs.length) {
      const english = h(
        'div',
        { class: 'dict-defs-en', hidden: true },
        h('ul', { class: 'dict-defs' }, ...defs.map((def) => h('li', { text: def }))),
      );
      const toggle = h('button', {
        type: 'button',
        class: 'btn ghost sm dict-english-toggle',
        'data-action': 'toggle-english',
        'aria-expanded': 'false',
        text: t('dict.showEnglish'),
        onclick: () => {
          const open = english.hidden;
          english.hidden = !open;
          toggle.setAttribute('aria-expanded', String(open));
          toggle.textContent = t(open ? 'dict.hideEnglish' : 'dict.showEnglish');
        },
      });
      defsBlock = [
        h('ul', { class: 'dict-defs dict-defs-es' }, ...defsEs.map((def) => h('li', { text: def }))),
        toggle,
        english,
      ];
    } else {
      defsBlock = [
        ...(defs.length && es ? [h('p', { class: 'hint', text: t('dict.defsEnglish') })] : []),
        h('ul', { class: 'dict-defs' }, ...defs.map((def) => h('li', { text: def }))),
      ];
    }

    const node = h(
      'li',
      {
        class: 'dict-row',
        'data-id': String(entry.id),
        'data-added': String(Boolean(isAdded)),
        'data-translated': String(defsEs.length > 0),
      },
      h(
        'div',
        { class: 'dict-head' },
        h('span', { class: 'dict-hanzi', lang: 'zh-Hans', text: hanzi }),
        audio,
      ),
      h('p', { class: 'dict-pinyin', html: pinyinHtml(entry.pinyinTone || entry.pinyinNum || '') }),
      hskLabel,
      // A Spanish gloss already translated in the lesson data wins over the
      // English CC-CEDICT ones; the English list stays, labelled.
      ...(gloss ? [h('p', { class: 'dict-gloss', text: gloss })] : []),
      ...defsBlock,
      examplesBlock(hanzi),
      h('div', { class: 'dict-actions' }, h('span', { class: 'hint dict-strokes-label', text: t('dict.strokesLabel') }), ...strokes, decomposeControl(hanzi), add),
    );
    // Level label, then the level filter can use it (data-hsk-level).
    state.rowLevels.push(
      lookupTag(hanzi, hskVersion)
        .then((tag) => {
          if (!node.isConnected) return;
          node.dataset.hskLevel = tag ? String(tag.level) : 'none';
          if (!tag) {
            hskLabel.remove();
            return;
          }
          hskLabel.textContent = hskLabelParts(tag, hskVersion)
            .map((part) => t(part.key, part.params))
            .join(' · ');
          hskLabel.hidden = false;
          if (state.chosenLevel) applyLevelFilter();
        })
        .catch(() => hskLabel.remove()),
    );
    return node;
  }

  /** Show only the rows whose HSK level matches the filter ('' = all). */
  function applyLevelFilter() {
    for (const rowNode of list.querySelectorAll('.dict-row')) {
      rowNode.hidden = Boolean(state.chosenLevel) && rowNode.dataset.hskLevel !== state.chosenLevel;
    }
  }

  /**
   * «Palabra del día»: la palabra, sus hanzis como fichas, «Ver sus hanzis» y
   * «Escribir sus hanzis» (el recorrido de escritura ya empezado), «Escrita
   * hoy ✓» cuando ya se escribió, y «Otra palabra» para escribir más.
   */
  async function wordOfTheDayCard(host) {
    const word = await getWordOfTheDay(state.wotdOffset);
    if (!word) return null;
    const stored = await storage.get('settings', WRITTEN_TODAY_KEY).catch(() => null);
    const written = isWrittenToday(stored, word.hanzi, localDayNumber());
    const decompose = decomposeControl(word.hanzi, 'btn');
    const write = writeControl(word.hanzi, 'btn');
    const card = h('div', { class: 'dict-empty-wotd', 'data-role': 'dict-wotd' });
    card.append(
      h('h3', { class: 'dict-empty-wotd-title', text: t('dict.wordOfTheDay') }),
      h('p', { class: 'dict-empty-wotd-hanzi', lang: 'zh-Hans', text: word.hanzi }),
      h('p', { class: 'dict-empty-wotd-pinyin pinyin', html: pinyinHtml(word.pinyin) }),
      h('p', { class: 'dict-empty-wotd-def', text: word.english }),
      // Only a word of 2+ hanzis can be broken down: its hanzis as chips, then
      // the two big buttons (see them / write them).
      ...(decompose ? [hanziChips(word.hanzi), h('div', { class: 'dict-wotd-actions' }, decompose, write)] : []),
      ...(written
        ? [h('p', { class: 'pill dict-wotd-written', 'data-role': 'dict-wotd-written', text: t('dict.writtenToday') })]
        : []),
      h('button', {
        type: 'button',
        class: 'btn ghost sm dict-other-word',
        'data-role': 'dict-other-word',
        text: t('dict.otherWord'),
        onclick: async () => {
          state.wotdOffset += 1;
          const next = await wordOfTheDayCard(host);
          host.replaceChildren(...(next ? [next] : []));
        },
      }),
    );
    return card;
  }

  /** Render the empty state with recent searches, word of the day, and shortcuts. */
  async function renderEmptyState() {
    const recent = await loadRecentSearches();

    const emptySection = h('div', { class: 'dict-empty' });

    // Title and subtitle
    emptySection.append(
      h('h2', { class: 'dict-empty-title', text: t('dict.emptyTitle') }),
      h('p', { class: 'dict-empty-subtitle', text: t('dict.emptySubtitle') }),
    );

    // Recent searches
    if (recent.length) {
      const recentSection = h('div', { class: 'dict-empty-recent' });
      const recentHeader = h('div', { class: 'cluster', style: 'justify-content: space-between; align-items: center; width: 100%;' });
      recentHeader.append(
        h('h3', { class: 'dict-empty-recent-title', text: t('dict.recentSearches') }),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          text: t('dict.clearRecent'),
          onclick: async () => {
            await clearRecentSearches();
            renderEmptyStateInto(emptySection);
          },
        }),
      );
      recentSection.append(recentHeader);

      const recentList = h('div', { class: 'dict-empty-recent-list' });
      for (const query of recent) {
        const item = h('span', { class: 'dict-empty-recent-item' });
        item.append(
          h('button', {
            type: 'button',
            class: 'btn ghost sm',
            style: 'padding: 0; font-size: inherit;',
            text: query,
            onclick: () => {
              input.value = query;
              run(query);
            },
          }),
          h('button', {
            type: 'button',
            'aria-label': `${t('dict.removeSearch')} ${query}`,
            class: 'btn ghost sm',
            style: 'padding: 0.1rem 0.3rem; line-height: 1;',
            innerHTML: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
            onclick: async (e) => {
              e.stopPropagation();
              await removeRecentSearch(query);
              renderEmptyStateInto(emptySection);
            },
          }),
        );
        recentList.append(item);
      }
      recentSection.append(recentList);
      emptySection.append(recentSection);
    }

    // Word of the day
    const wotdHost = h('div', { class: 'dict-wotd-host', 'data-role': 'dict-wotd-host' });
    const wotd = await wordOfTheDayCard(wotdHost);
    if (wotd) {
      wotdHost.append(wotd);
      emptySection.append(wotdHost);
    }

    // Shortcuts
    const shortcutsSection = h('div', { class: 'dict-empty-shortcuts' });
    const shortcuts = [
      {
        label: t('dict.shortcutRadicals'),
        desc: t('dict.shortcutRadicalsDesc'),
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`,
        href: href('learn/strokes'),
      },
      {
        label: t('dict.shortcutHsk'),
        desc: t('dict.shortcutHskDesc'),
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>`,
        href: href('learn/hsk-lists'),
      },
      {
        label: t('dict.shortcutPhrases'),
        desc: t('dict.shortcutPhrasesDesc'),
        icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
        href: href('learn/sentences'),
      },
    ];
    for (const sc of shortcuts) {
      const a = h('a', { class: 'dict-empty-shortcut', href: sc.href });
      const iconSpan = h('span', { style: 'display: flex; flex-shrink: 0;' });
      iconSpan.innerHTML = sc.icon;
      a.append(iconSpan);
      const textDiv = h('div');
      textDiv.append(
        h('span', { style: 'display: block; font-weight: 600;', text: sc.label }),
        h('span', { class: 'hint', style: 'display: block;', text: sc.desc }),
      );
      a.append(textDiv);
      shortcutsSection.append(a);
    }
    emptySection.append(shortcutsSection);

    return emptySection;
  }

  /** Helper to re-render empty state into a container. */
  async function renderEmptyStateInto(target) {
    target.replaceChildren(await renderEmptyState());
  }

  async function run(query) {
    const seq = (state.seq += 1);
    state.rowLevels = [];
    list.replaceChildren();
    note.hidden = true;
    levelFilter.hidden = true;
    if (!query) {
      setState('empty');
      setStatus('dict.empty');
      // Render the rich empty state
      const emptySection = await renderEmptyState();
      list.replaceChildren(emptySection);
      return;
    }
    setState('loading');
    setStatus('dict.loading');

    // Save to recent searches
    await addRecentSearch(query);

    let results;
    try {
      results = await search(query, { limit: RESULT_LIMIT, spanish: getLocale() === 'es' });
    } catch (err) {
      if (seq !== state.seq || !state.alive) return;
      console.error('dictionary: search failed', err);
      setState('error');
      // No HTTP status = the network itself failed (offline / DNS).
      setStatus(err?.status === undefined ? 'dict.offline' : 'dict.error');
      return;
    }
    if (seq !== state.seq || !state.alive) return;

    if (!results.length) {
      setState('none');
      setStatus('dict.noResults', { query });
      list.append(h('p', { class: 'hint', text: t('dict.noResultsHint') }));
      return;
    }

    const added = await deckIdentity();
    if (seq !== state.seq || !state.alive) return;

    const glosses = getLocale() === 'es' ? await loadGlosses().catch(() => null) : null;
    if (seq !== state.seq || !state.alive) return;

    setState('results');
    setStatus(null);
    list.replaceChildren(
      ...results.map((entry) => {
        // One deck entry per row: the row asks "already there?" and the button
        // writes the very same shape (N6: 好 hǎo in the deck must not make
        // 好 hào look added).
        const deckEntry = reviewEntryFrom(entry, 'dict');
        return row(entry, deckEntry, added.has(deckEntry), glosses?.get(entry.simp || entry.trad) ?? '');
      }),
    );
    // Small note, once, only when at least one row shows a translated gloss.
    note.hidden = !results.some((entry) => Array.isArray(entry.defsEs) && entry.defsEs.length);
    levelFilter.hidden = false;
    applyLevelFilter();
  }

  input.addEventListener('input', () => {
    clearTimeout(state.timer);
    const query = input.value.trim();
    if (!query) {
      run('');
      return;
    }
    state.timer = setTimeout(() => run(query), DEBOUNCE_MS);
  });

  setState('empty');
  setStatus('dict.empty');
  // Initial render of empty state
  const emptySection = await renderEmptyState();
  list.replaceChildren(emptySection);
  input.focus({ preventScroll: true });

  return () => {
    state.alive = false;
    clearTimeout(state.timer);
  };
}

/**
 * One example sentence: highlighted zh, pinyin, translation, audio, and the
 * «Guardar frase» button. Exported (not nested in render) so a test can render
 * one row without a browser and check the Spanish rule.
 *
 * The rule (REVIEW §5): with the app in Spanish, an example whose `es` is
 * missing or is just the English original is shown marked «en inglés», and no
 * «Guardar frase» is offered — otherwise the card would store English as its
 * Spanish side.
 *
 * @param {{id:number, zh:string, pinyin:string, en:string, es?:string}} sentence
 * @param {string} word the dictionary word the example illustrates
 * @param {(key:string, params?:object)=>void} [setStatus] screen status line
 */
export function exampleItem(sentence, word, setStatus = () => {}) {
  const zh = h(
    'p',
    { class: 'dict-example-zh', lang: 'zh-Hans' },
    ...highlightWord(sentence.zh, word).map((part) =>
      part.hit
        ? h('strong', { class: 'dict-example-hit', text: part.text })
        : document.createTextNode(part.text),
    ),
  );

  const markEnglish = getLocale() === 'es' && !hasSpanishTranslation(sentence);

  const actions = [];
  // No browser voice for Chinese -> no audio button (and never an error).
  if (isTtsAvailable()) {
    const audio = h('button', {
      type: 'button',
      class: 'btn ghost sm',
      text: t('dict.audio'),
      'aria-label': t('dict.exampleAudioFor', { zh: sentence.zh }),
      onclick: async () => {
        const result = await speak(sentence.zh);
        if (!result.ok) audio.remove(); // a missing voice/file hides it, silently
      },
    });
    actions.push(audio);
  }
  if (!markEnglish) {
    actions.push(
      h('button', {
        type: 'button',
        class: 'btn sm',
        text: t('phrase.save'),
        'aria-label': t('phrase.saveFor', { hanzi: sentence.zh }),
        onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            // A phrase card (kind 'phrase'): hanzi + pinyin + translation, and
            // the 10-a-day sentence cap shared with Leer and Diálogos. `ex`
            // keeps the id out of the dictionary entry id space (both are
            // small integers).
            const result = await addPhrase({
              id: `ex${sentence.id}`,
              hanzi: sentence.zh,
              pinyin: sentence.pinyin,
              english: sentence.en,
              meaningEs: getLocale() === 'es' ? [exampleTranslation(sentence, getLocale())] : [],
              source: 'sentences',
            });
            if (result.limited) {
              button.disabled = false;
              setStatus('phrase.limit', { max: MAX_NEW_PHRASES_PER_DAY });
              return;
            }
            button.textContent = t('dict.added');
            setStatus(result.created ? 'dict.addedToReview' : 'dict.exampleAlreadyInReview', {
              hanzi: sentence.zh,
            });
          } catch (err) {
            console.error('dictionary: add example to review failed', err);
            button.disabled = false;
            setStatus('dict.addError');
          }
        },
      }),
    );
  }

  return h(
    'li',
    { class: 'dict-example', 'data-spanish': markEnglish ? 'false' : 'true' },
    zh,
    h('p', { class: 'dict-example-pinyin', html: pinyinHtml(sentence.pinyin) }),
    h(
      'p',
      { class: 'dict-example-tr', lang: markEnglish ? 'en' : undefined },
      ...(markEnglish ? [h('span', { class: 'pill dict-example-lang', text: t('phrase.englishOnly') }), ' '] : []),
      exampleTranslation(sentence, getLocale()),
    ),
    h('div', { class: 'dict-example-actions' }, ...actions),
  );
}

