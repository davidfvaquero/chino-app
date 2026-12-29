/**
 * Read screen — "Leer y escuchar": graded readings and dialogues with
 * tap-a-word lookup and TTS.
 *
 * `#/read`                     lists the readings (from the level index).
 * `#/read?kind=dialogues`      lists the dialogues (REVIEW-app-chino §2.5: they
 *                              live here as a filter, not in Aprender).
 * `#/read/<id>`                opens one reading.
 * `#/read/dialogue/<id>`       opens one dialogue (delegates to
 *                              src/learn/dialogues.js, which owns its reader).
 *
 * Contract: titleKey + render(container, ctx) — see src/main.js.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import * as dictionary from '../dictionary.js';
import { addToReview } from '../srs.js';
import { speak, speakAll, stopSpeaking, isTtsAvailable } from '../audio.js';
import { pinyinHtml } from '../tone.js';
import { pinyinToggle, getSettings, setSetting } from '../settings.js';
import { normalizeReading, tokenizeLine, wordPanel, reviewEntryFrom } from '../reading/model.js';
import { loadIndex, loadReading, LEVELS, DEFAULT_LEVEL, normalizeLevel } from '../reading/data.js';
import { phraseSaveControl } from '../phrase.js';

export const titleKey = 'screens.read.title';

/** Filter of the list: readings (default) or dialogues. Pure. */
export const KINDS = ['readings', 'dialogues'];
export function resolveKind(params = {}) {
  return params.kind === 'dialogues' ? 'dialogues' : 'readings';
}

/** Picker labels per level; unknown levels use `home.level.<name>`. */
const LEVEL_LABEL_KEYS = { hsk2: 'hsk2.level', hsk3: 'hsk3.level' };

/** Hash path for the list (`read`) or one reading, keeping the level. */
const readPath = (level, id) => {
  const path = id ? `read/${id}` : 'read';
  return level === DEFAULT_LEVEL ? path : `${path}?level=${level}`;
};

/** Hash path of the dialogues filter, keeping the level. */
const dialoguesPath = (level) =>
  `read?kind=dialogues${level && level !== DEFAULT_LEVEL ? `&level=${level}` : ''}`;

/**
 * Level for this render: `?level=` wins (and is remembered), else the stored
 * `readingLevel`, else hsk1 — so old `#/read` and `#/read/<id>` links work.
 */
async function resolveLevel(ctx) {
  const requested = ctx?.route?.params?.level;
  if (LEVELS.includes(requested)) {
    setSetting('readingLevel', requested).catch(() => {});
    return requested;
  }
  try {
    return normalizeLevel((await getSettings()).readingLevel);
  } catch {
    return DEFAULT_LEVEL;
  }
}

/** "Lecturas | Diálogos" filter shown at the top of both lists. */
function kindPicker(ctx, active, level) {
  const options = [
    ['readings', () => ctx.navigate(readPath(level))],
    ['dialogues', () => ctx.navigate(dialoguesPath(level))],
  ];
  return h(
    'div',
    { class: 'level-picker', role: 'group', 'aria-label': t('read.kindLabel') },
    ...options.map(([kind, go]) =>
      h('button', {
        type: 'button',
        class: 'btn option',
        'data-kind': kind,
        'aria-pressed': String(kind === active),
        text: t(`read.kind.${kind}`),
        onclick: go,
      }),
    ),
  );
}

/** Dialogues list or reader: src/learn/dialogues.js owns both views. */
async function renderDialogues(container, ctx, id) {
  const module = await import('../learn/dialogues.js');
  return module.render(container, {
    ...ctx,
    route: { ...ctx.route, segments: id ? ['dialogues', id] : [] },
  });
}

export async function render(container, ctx) {
  const id = ctx?.route?.segments?.[0];
  reset(container).append(h('p', { class: 'muted', text: t('read.loading') }));
  try {
    if (id === 'dialogue' && ctx?.route?.segments?.[1]) {
      return await renderDialogues(container, ctx, ctx.route.segments[1]);
    }
    if (!id && resolveKind(ctx?.route?.params) === 'dialogues') {
      await renderDialoguesList(container, ctx);
      return;
    }
    const level = await resolveLevel(ctx);
    if (id) return await renderReader(container, ctx, id, level);
    else await renderList(container, ctx, level);
  } catch (err) {
    console.error('read screen', err);
    reset(container).append(h('p', { class: 'error', text: t('read.error') }));
  }
}

/** Dialogs filter: the chips + the dialogues list (its own module renders it). */
async function renderDialoguesList(container, ctx) {
  const level = normalizeLevel(ctx?.route?.params?.level);
  const shell = h('div', { class: 'read-shell' });
  const panel = h('div', { class: 'read-dialogues' });
  reset(container);
  shell.append(kindPicker(ctx, 'dialogues', level), panel);
  container.append(shell);
  await renderDialogues(panel, ctx, null);
  container.focus({ preventScroll: true });
}

async function renderList(container, ctx, level) {
  const readings = await loadIndex(level);
  reset(container);
  const picker = h(
    'div',
    { class: 'level-picker', role: 'group', 'aria-label': t('home.level.label') },
    ...LEVELS.map((name) =>
      h('button', {
        type: 'button',
        class: 'btn option',
        'data-level': name,
        'aria-pressed': String(name === level),
        text: t(LEVEL_LABEL_KEYS[name] ?? `home.level.${name}`),
        onclick: () => ctx.navigate(`read?level=${name}`),
      }),
    ),
  );
  if (!readings.length) {
    container.append(kindPicker(ctx, 'readings', level), picker, h('div', { class: 'read-empty' }, h('h2', { class: 'read-empty-title', text: t('read.emptyTitle') }), h('p', { class: 'read-empty-body', text: t('read.emptyBody') })));
    return;
  }
  container.append(
    kindPicker(ctx, 'readings', level),
    picker,
    h(
      'section',
      { class: 'menu', 'aria-label': t(titleKey) },
      ...readings.map((reading) =>
        h(
          'button',
          {
            type: 'button',
            class: 'card field',
            'data-reading': reading.id,
            onclick: () => ctx.navigate(readPath(level, reading.id)),
          },
          h('span', { class: 'card-title', text: reading.title }),
          ...(reading.pinyin ? [h('span', { class: 'hint', html: pinyinHtml(reading.pinyin) })] : []),
          h('span', { class: 'muted', text: reading.topic }),
        ),
      ),
    ),
  );
  container.focus({ preventScroll: true });
}

async function renderReader(container, ctx, id, level) {
  // A pre-defined id whose file has not been written yet is normal ("coming
  // soon"); a network failure offline is not, and saying "coming soon" would be
  // a lie (REVIEW-3 I9). fetchData throws a TypeError only when the fetch itself
  // fails, so that is the offline case.
  let raw = null;
  let offline = false;
  try {
    raw = await loadReading(id, { level });
  } catch (err) {
    offline = err instanceof TypeError;
  }
  if (!raw) {
    reset(container).append(
      h('p', { class: offline ? 'error' : 'muted', text: t(offline ? 'common.offline' : 'common.comingSoon') }),
      h('button', { type: 'button', class: 'btn', text: t('read.back'), onclick: () => ctx.navigate(readPath(level)) }),
    );
    return;
  }
  const reading = normalizeReading(raw);
  reset(container);

  const panel = h('aside', { class: 'word-panel', hidden: true, 'data-role': 'panel' });

  const showWord = async (word) => {
    const entry = await dictionary.lookup(word, { spanish: getLocale() === 'es' });
    const vm = wordPanel(word, entry);
    const spanish = getLocale() === 'es' ? dictionary.distinctDefs(vm.spanish) : [];
    let defsNodes;
    if (spanish.length) {
      // Spanish first, the English original behind a discreet per-entry toggle.
      const english = dictionary.distinctDefs(vm.english);
      const englishBox = h(
        'div',
        { class: 'defs-en', hidden: true },
        h('ul', { class: 'defs' }, ...english.map((d) => h('li', { text: d }))),
      );
      const toggle = h('button', {
        type: 'button',
        class: 'btn ghost sm',
        'data-action': 'toggle-english',
        'aria-expanded': 'false',
        text: t('read.showEnglish'),
        onclick: () => {
          const open = englishBox.hidden;
          englishBox.hidden = !open;
          toggle.setAttribute('aria-expanded', String(open));
          toggle.textContent = t(open ? 'read.hideEnglish' : 'read.showEnglish');
        },
      });
      defsNodes = [
        h('ul', { class: 'defs defs-es' }, ...spanish.map((d) => h('li', { text: d }))),
        h('p', { class: 'hint panel-note', text: t('read.machineTranslation') }),
        toggle,
        englishBox,
      ];
    } else {
      defsNodes = vm.english.length
        ? [h('ul', { class: 'defs' }, ...vm.english.map((d) => h('li', { text: d })))]
        : [];
    }

    reset(panel);
    panel.hidden = false;
    panel.append(
      h('h3', { class: 'panel-hanzi', lang: 'zh-Hans', text: vm.hanzi }),
      vm.found
        ? h('p', { class: 'pinyin py-keep', html: pinyinHtml(vm.pinyin) })
        : h('p', { class: 'muted', text: t('read.notFound', { word }) }),
      ...defsNodes,
      vm.found
        ? h('button', {
            type: 'button',
            class: 'btn primary',
            'data-action': 'add-review',
            text: t('read.addToReview'),
            onclick: async (event) => {
              const button = event.currentTarget;
              await addToReview(reviewEntryFrom(entry, 'reading'));
              button.disabled = true;
              button.textContent = t('read.added');
            },
          })
        : null,
      h('button', {
        type: 'button',
        class: 'btn ghost sm',
        text: t('read.close'),
        onclick: () => {
          panel.hidden = true;
        },
      }),
    );
  };

  const ttsOk = isTtsAvailable();
  const lines = await Promise.all(
    reading.lines.map((line, index) => buildLine(line, index, ttsOk, showWord, reading.id)),
  );

  const article = h('article', { class: 'reading', 'data-reading': reading.id }, ...lines);
  const pinyinButton = pinyinToggle();
  let playing = null;
  const resetPlay = () => {
    playing = null;
    playButton.textContent = t('read.playAll');
    playButton.setAttribute('aria-pressed', 'false');
  };
  const stopPlay = () => {
    resetPlay();
    stopSpeaking();
  };
  const playAll = async () => {
    if (playing) {
      stopPlay();
      return;
    }
    const run = Symbol();
    playing = run;
    playButton.textContent = t('dialogues.stop');
    playButton.setAttribute('aria-pressed', 'true');
    await speakAll(
      reading.lines.map((line) => line.hanzi),
      {
        optionsOf: (_text, i) => ({ voice: reading.lines[i].speaker === 'B' ? 'b' : 'a' }),
        isPlaying: () => playing === run,
      },
    );
    if (playing === run) resetPlay();
  };
  const playButton = h('button', {
    type: 'button',
    class: 'btn ghost sm',
    'data-action': 'play-all',
    'aria-pressed': 'false',
    text: t('read.playAll'),
    onclick: playAll,
  });

  container.append(
    h(
      'section',
      { class: 'reader' },
      h('h2', { text: reading.title }),
      h(
        'div',
        { class: 'row' },
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          'data-action': 'back',
          text: t('read.back'),
          onclick: () => ctx.navigate(readPath(level)),
        }),
        pinyinButton,
        ttsOk ? playButton : null,
      ),
      h('p', { class: 'muted', text: t('read.tapWord') }),
      article,
      panel,
      h('button', {
        type: 'button',
        class: 'btn primary lg block',
        'data-action': 'done',
        text: t('read.markDone'),
        onclick: () => {
          window.dispatchEvent(
            new CustomEvent('chino:reading_done', {
              detail: { id: reading.id, title: reading.title, level },
            }),
          );
          ctx.navigate(readPath(level));
        },
      }),
    ),
  );
  container.focus({ preventScroll: true });
  return stopPlay;
}

async function buildLine(line, index, ttsOk, showWord, readingId) {
  const tokens = await tokenizeLine(line.hanzi, dictionary.segment);
  const body = tokens.map((token) =>
    token.word
      ? h('button', {
          type: 'button',
          class: 'word',
          'data-word': token.text,
          lang: 'zh-Hans',
          text: token.text,
          onclick: () => showWord(token.text),
        })
      : h('span', { class: 'punct', text: token.text }),
  );
  return h(
    'div',
    { class: 'line', 'data-line': index + 1 },
    line.speaker ? h('span', { class: 'speaker', 'aria-label': t('read.speaker', { name: line.speaker }), text: line.speaker }) : null,
    h('p', { class: 'hanzi' }, ...body),
    h('p', { class: 'pinyin', html: pinyinHtml(line.pinyin) }),
    h('p', { class: 'english muted', text: line.english }),
    h(
      'div',
      { class: 'row line-actions' },
      ttsOk
        ? h('button', {
            type: 'button',
            class: 'btn sm play',
            'data-action': 'play-line',
            'aria-label': t('read.playLine', { n: index + 1 }),
            text: '▶',
            onclick: () => speak(line.hanzi, { voice: line.speaker === 'B' ? 'b' : 'a' }),
          })
        : null,
      phraseSaveControl(
        { hanzi: line.hanzi, pinyin: line.pinyin, translation: line.english },
        { source: 'reading', sourceDetail: readingId },
      ),
    ),
  );
}
