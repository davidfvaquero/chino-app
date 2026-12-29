/**
 * Descomponer una palabra — `#/learn/palabra`.
 *
 * Escribes una palabra en hanzi (你好, 图书馆), en pinyin con o sin tonos
 * (tushuguan, tú shū guǎn) o en español/inglés (biblioteca) y la pantalla dice
 * de qué hanzis está compuesta: pinyin, significado, radical, trazos, palabras
 * que lo usan, audio, «Añadir al repaso» y escritura a mano (uno a uno o todos
 * seguidos con progreso).
 *
 * Sustituye a «Palabra del día» y «Hanzi del día» (docs/REVIEW-app-chino.md):
 * `#/learn/hanzi-del-dia` redirige aquí (src/screens/learn.js).
 *
 * Contract: titleKey + render(container, ctx); textos en palabra.*
 * (src/locales/{es,en}.d/palabra.json). Ganchos para pruebas: `[data-role=...]`
 * palabra / palabra-input / palabra-word / palabra-char / palabra-choice /
 * palabra-count / palabra-writer; el contenedor expone data-state.
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { hanziCell, zhText } from '../hanzi.js';
import { pinyinHtml } from '../tone.js';
import { speak } from '../audio.js';
import { lookup, search, segment } from '../dictionary.js';
import { tonelessKey } from '../pinyin.js';
import { addToReview } from '../srs.js';
import { loadStrokes } from './strokes-data.js';
import { getDecomposition, loadRadicalIndex } from './radicals.js';
import { createWritingBoard } from './hanzi-write-board.js';
import { ensureDailyHanziStyles } from './hanzi-dia.css.js';
import { splitQuery, charsOf, isHanziChar, charCard, wordCard, glossOf, glossIsReference, joinWritten } from './palabra-logic.js';

export const titleKey = 'palabra.title';

const plural = (base, n) => `${base}.${Number(n) === 1 ? 'one' : 'other'}`;
const SOURCE = 'palabra';

const STYLE_ID = 'palabra-style';
const CSS = `
.palabra-form { display: grid; gap: .5rem; }
.palabra-head { display: flex; align-items: center; gap: .875rem; flex-wrap: wrap; }
.palabra-head .hz-cell { flex: none; }
.palabra-info { display: grid; gap: .15rem; min-width: 0; }
.palabra-info p { margin: 0; }
.palabra-chars { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 15rem), 1fr)); }
.palabra-char { display: grid; gap: .4rem; text-align: start; }
.palabra-char-head { display: flex; align-items: center; gap: .6rem; }
.palabra-char-head .hz-cell { flex: none; }
.palabra-char-meta { margin: 0; color: var(--ink-soft); font-size: var(--fs-sm); }
.palabra-common { margin: 0; padding-inline-start: 1.1rem; }
.palabra-choices { display: grid; gap: .5rem; }
.palabra-choice { text-align: start; }
.palabra-choice .hanzi { font-family: var(--font-hanzi); font-size: 1.3em; }
.palabra-writer:empty { display: none; }
.palabra-writer h3 { margin: 0; }
`;

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

let radicalMap = null;
/**
 * Radical Kangxi por símbolo y por número (cargado una vez). El símbolo de la
 * descomposición puede ser una variante (亻, 讠, 阝): el número Kangxi da su
 * lectura canónica (rén, yán, yì).
 */
function radicals() {
  radicalMap ??= loadRadicalIndex()
    .then((list) => {
      const bySymbol = new Map();
      const byNumber = new Map();
      for (const radical of list ?? []) {
        bySymbol.set(radical.symbol, radical);
        byNumber.set(Number(radical.number), radical);
      }
      return { bySymbol, byNumber };
    })
    .catch(() => ({ bySymbol: new Map(), byNumber: new Map() }));
  return radicalMap;
}

/** Una fila por hanzi: diccionario, trazos, radical y palabras que lo usan. */
async function resolveChar(hanzi, { spanish }) {
  const [entry, set, decomposition, index, hits] = await Promise.all([
    lookup(hanzi, { spanish }).catch(() => null),
    loadStrokes(hanzi).catch(() => null),
    getDecomposition(hanzi).catch(() => null),
    radicals(),
    search(hanzi, { limit: 30, spanish }).catch(() => []),
  ]);
  const radicalInfo = decomposition?.radical
    ? index.bySymbol.get(decomposition.radical)
      ?? (decomposition.kangxiNumber ? index.byNumber.get(Number(decomposition.kangxiNumber)) ?? null : null)
    : null;
  // Una entrada que solo dice «variante de» / «abreviatura de» no enseña nada:
  // si otra entrada del mismo carácter sí tiene significado (书: «libro»), esa.
  const chosen = entry && !glossIsReference(entry)
    ? entry
    : (hits ?? []).find((hit) => hit?.simp === hanzi && !glossIsReference(hit)) ?? entry;
  const common = (hits ?? [])
    .filter((hit) => hit?.simp && charsOf(hit.simp).length > 1 && hit.simp.includes(hanzi) && hit.simp !== hanzi)
    .map((hit) => ({ hanzi: hit.simp, pinyin: hit.pinyinTone ?? '', meaning: glossOf(hit) }));
  return charCard({ hanzi, entry: chosen, strokes: set?.strokes?.length ?? null, decomposition, radicalInfo, common });
}

async function buildWord(word, { spanish, entry } = {}) {
  const [rows, own] = await Promise.all([
    Promise.all(charsOf(word).map((char) => resolveChar(char, { spanish }))),
    entry === undefined ? lookup(word, { spanish }).catch(() => null) : entry,
  ]);
  return wordCard({ word, entry: own, chars: rows });
}

/**
 * Resuelve cada unidad de la consulta: tiradas de hanzi (con segmentación si
 * son frases) y texto latino (pinyin o español/inglés: una o varias
 * coincidencias para elegir).
 */
async function collect(text, { spanish }) {
  const plan = splitQuery(text);
  const items = [];
  for (const unit of plan.units) {
    if (unit.kind === 'word') {
      const exact = await lookup(unit.text, { spanish }).catch(() => null);
      if (exact || unit.chars.length === 1) {
        items.push({ kind: 'word', view: await buildWord(unit.text, { spanish, entry: exact }) });
        continue;
      }
      const parts = (await segment(unit.text).catch(() => [])).filter((part) => part && charsOf(part).every(isHanziChar));
      if (parts.length > 1 && parts.join('') === unit.text) {
        for (const part of parts) items.push({ kind: 'word', view: await buildWord(part, { spanish }) });
        continue;
      }
      items.push({ kind: 'word', view: await buildWord(unit.text, { spanish, entry: null }) });
    } else {
      const hits = await search(unit.text, { limit: 8, spanish }).catch(() => []);
      // Pinyin sin tonos: si una sola lectura coincide letra a letra, esa es.
      const key = tonelessKey(unit.text);
      const reading = hits.filter((hit) => tonelessKey(hit.pinyinTone ?? hit.pinyinNum ?? '') === key);
      if (!hits.length) items.push({ kind: 'none', text: unit.text });
      else if (reading.length === 1) items.push({ kind: 'word', view: await buildWord(reading[0].simp, { spanish, entry: reading[0] }) });
      else if (hits.length === 1) items.push({ kind: 'word', view: await buildWord(hits[0].simp, { spanish, entry: hits[0] }) });
      else items.push({ kind: 'choices', text: unit.text, hits });
    }
  }
  return { kind: plan.kind, items };
}

/** Botón «Añadir al repaso» (idempotente: addToReview no duplica). */
function addButton(entry, labelKey) {
  const button = h('button', {
    type: 'button',
    class: 'btn sm palabra-add',
    'data-role': 'palabra-add',
    'aria-label': t(labelKey),
    text: t('palabra.addShort'),
    onclick: async () => {
      button.disabled = true;
      try {
        await addToReview({ ...entry, source: SOURCE });
        button.textContent = t('palabra.added');
      } catch {
        button.disabled = false;
        button.textContent = t('palabra.addErrorShort');
      }
    },
  });
  return button;
}

function charNode(card) {
  const meta = [];
  if (card.radical) {
    meta.push(card.radical.pinyin
      ? t('palabra.radical', { symbol: card.radical.symbol, pinyin: card.radical.pinyin })
      : t('palabra.radicalNoPinyin', { symbol: card.radical.symbol }));
  }
  meta.push(card.strokeCount == null ? t('palabra.noStrokes') : t(plural('palabra.strokes', card.strokeCount), { n: card.strokeCount }));
  if (card.parts.length) meta.push(t('palabra.parts', { parts: card.parts.join(' ') }));
  return h(
    'article',
    { class: 'card stack palabra-char', 'data-role': 'palabra-char', 'data-hanzi': card.hanzi },
    h(
      'div',
      { class: 'palabra-char-head' },
      hanziCell(card.hanzi, 'md'),
      h('div', { class: 'palabra-info' },
        h('p', { class: 'pinyin', 'data-pinyin': card.pinyin, html: pinyinHtml(card.pinyin) }),
        h('p', { text: card.meaning || t('palabra.meaningMissing') })),
    ),
    h('p', { class: 'palabra-char-meta', text: meta.join(' · ') }),
    card.common.length
      ? h('ul', { class: 'palabra-common' }, ...card.common.map((word) =>
        h('li', {}, zhText(word.hanzi), ' ', h('span', { class: 'pinyin', text: word.pinyin }), ' ', h('span', { class: 'muted', text: word.meaning }))))
      : null,
    h('div', { class: 'cluster' },
      addButton({ hanzi: card.hanzi, pinyin: card.pinyin, english: card.meaning }, 'palabra.addChar')),
  );
}

function wordNode(view, { onWrite, onWriteOne }) {
  const count = view.chars.length;
  const withStrokes = view.chars.some((card) => card.strokeCount != null);
  return h(
    'section',
    { class: 'card stack palabra-word', 'data-role': 'palabra-word', 'data-hanzi': view.hanzi },
    h(
      'div',
      { class: 'palabra-head' },
      hanziCell(view.hanzi, 'lg'),
      h('div', { class: 'palabra-info' },
        h('p', { class: 'pinyin', 'data-pinyin': view.pinyin, html: pinyinHtml(view.pinyin) }),
        h('p', { text: view.meaning || t('palabra.meaningMissing') }),
        view.meaningIsEnglish ? h('p', { class: 'muted', text: t('palabra.englishOnly') }) : null),
    ),
    h('div', { class: 'cluster' },
      h('button', { type: 'button', class: 'btn sm palabra-audio', 'data-role': 'palabra-audio', text: t('palabra.audio'), onclick: () => speak(view.hanzi) }),
      addButton({ hanzi: view.hanzi, pinyin: view.pinyin, english: view.meaning }, 'palabra.addWord')),
    count > 1 && withStrokes
      ? h('button', { type: 'button', class: 'btn primary block palabra-write-all', 'data-role': 'palabra-write-all', text: t('palabra.writeAll'), onclick: onWrite })
      : null,
    h('p', {
      class: 'muted palabra-count',
      'data-role': 'palabra-count',
      text: count > 1 ? t(plural('palabra.formedBy', count), { n: count }) : t('palabra.single'),
    }),
    h('div', { class: 'palabra-chars' }, ...view.chars.map((card) => {
      const node = charNode(card);
      if (card.strokeCount != null) {
        node.append(h('button', {
          type: 'button',
          class: 'btn sm palabra-write-one',
          'data-role': 'palabra-write-one',
          text: t('palabra.writeThis'),
          onclick: () => onWriteOne(card),
        }));
      }
      return node;
    })),
  );
}

export async function render(container, ctx = {}) {
  const doc = container.ownerDocument ?? (typeof document === 'undefined' ? null : document);
  if (doc) {
    ensureStyles(doc);
    ensureDailyHanziStyles(doc);
  }
  let disposed = false;
  let runToken = 0;
  let writerDispose = null;

  const input = h('input', {
    class: 'field',
    id: 'palabra-input',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    'aria-label': t('palabra.inputLabel'),
    placeholder: t('palabra.placeholder'),
    'data-role': 'palabra-input',
  });
  const results = h('div', { class: 'palabra-results', 'data-role': 'palabra-results', 'aria-live': 'polite' });
  const writer = h('div', { class: 'palabra-writer', 'data-role': 'palabra-writer-host' });
  const form = h(
    'form',
    { class: 'palabra-form', onsubmit: (event) => { event.preventDefault(); run(input.value); } },
    h('label', { for: 'palabra-input', text: t('palabra.inputLabel') }),
    input,
    h('button', { type: 'submit', class: 'btn primary block', 'data-role': 'palabra-submit', text: t('palabra.submit') }),
  );

  const state = (value) => { results.dataset.state = value; };

  function showIdle() {
    state('empty');
    reset(results).append(h('p', { class: 'muted palabra-idle', 'data-role': 'palabra-idle', text: t('palabra.empty') }));
  }

  function closeWriter() {
    writerDispose?.();
    writerDispose = null;
    reset(writer);
  }

  /** Lienzo para un hanzi; `queue` son los hanzi con datos de trazos. */
  function openWriter(queue, start = 0) {
    closeWriter();
    const panel = h('section', { class: 'card stack palabra-writer', 'data-role': 'palabra-writer', 'aria-live': 'polite' });
    writer.append(panel);
    if (!queue.length) {
      panel.append(h('p', { class: 'muted', text: t('palabra.noStrokes') }));
      return;
    }
    let index = Math.max(0, Math.min(start, queue.length - 1));
    let board = null;
    const written = [];
    const heading = h('h3');
    const next = h('button', { type: 'button', class: 'btn primary palabra-next', 'data-role': 'palabra-next', text: t('palabra.next'), onclick: () => step(index + 1) });
    const repeat = h('button', { type: 'button', class: 'btn palabra-repeat', 'data-role': 'palabra-repeat', text: t('palabra.repeat'), onclick: () => board?.reset() });
    const skip = h('button', { type: 'button', class: 'btn palabra-skip', 'data-role': 'palabra-skip', text: t('palabra.skip'), onclick: () => step(index + 1) });
    const close = h('button', { type: 'button', class: 'btn palabra-close', 'data-role': 'palabra-close', text: t('palabra.close'), onclick: closeWriter });
    const actions = h('div', { class: 'cluster' }, next, repeat, skip, close);
    panel.append(heading, actions);
    writerDispose = () => { board?.dispose(); board = null; };

    function step(target) {
      if (disposed || target >= queue.length) { summary(); return; }
      index = target;
      const card = queue[target];
      next.hidden = true;
      repeat.hidden = true;
      skip.hidden = false;
      heading.textContent = t('palabra.writing', { hanzi: card.hanzi, current: target + 1, total: queue.length });
      board?.dispose();
      board?.element.remove();
      board = null;
      loadStrokes(card.hanzi).then((set) => {
        if (disposed || index !== target) return;
        if (!set) { step(target + 1); return; }
        board = createWritingBoard({
          set,
          hanzi: card.hanzi,
          onComplete: () => {
            if (!written.includes(card.hanzi)) written.push(card.hanzi);
            next.hidden = false;
            repeat.hidden = false;
            skip.hidden = true;
          },
          // «Repetir» vuelve al primer trazo: se esconde lo de después.
          onReset: () => {
            next.hidden = true;
            repeat.hidden = true;
            skip.hidden = false;
          },
        });
        panel.insertBefore(board.element, actions);
        board.focus();
      }).catch(() => step(target + 1));
    }

    function summary() {
      board?.dispose();
      board = null;
      const chars = joinWritten(written);
      const list = written.length ? written.slice() : queue.map((card) => card.hanzi);
      const add = h('button', {
        type: 'button',
        class: 'btn primary palabra-add-written',
        'data-role': 'palabra-add-written',
        text: t('palabra.addWritten'),
        onclick: async () => {
          add.disabled = true;
          try {
            for (const hanzi of list) {
              const card = queue.find((row) => row.hanzi === hanzi);
              await addToReview({ hanzi, pinyin: card?.pinyin ?? '', english: card?.meaning ?? '', source: SOURCE });
            }
            add.textContent = t('palabra.written');
          } catch {
            add.disabled = false;
            add.textContent = t('palabra.addErrorShort');
          }
        },
      });
      panel.replaceChildren(
        h('h3', { class: 'palabra-summary', 'data-role': 'palabra-summary', text: chars ? t('palabra.summary', { chars }) : t('palabra.summaryNone') }),
        h('div', { class: 'cluster' }, add, h('button', { type: 'button', class: 'btn', text: t('palabra.close'), onclick: closeWriter })),
      );
    }

    step(start);
  }

  function choicesNode(item, spanish) {
    const list = h('div', { class: 'palabra-choices', 'data-role': 'palabra-choices' });
    for (const hit of item.hits) {
      list.append(h('button', {
        type: 'button',
        class: 'card field palabra-choice',
        'data-role': 'palabra-choice',
        'data-hanzi': hit.simp,
        onclick: async () => {
          state('loading');
          reset(results).append(h('p', { class: 'muted', text: t('common.loading') }));
          const view = await buildWord(hit.simp, { spanish, entry: hit });
          if (!disposed) paint([{ kind: 'word', view }]);
        },
      },
      h('span', { class: 'hanzi', lang: 'zh-Hans', text: hit.simp }),
      h('span', { class: 'pinyin', html: pinyinHtml(hit.pinyinTone ?? '') }),
      h('span', { class: 'muted', text: glossOf(hit) })));
    }
    return h('section', { class: 'card stack' },
      h('p', { class: 'muted', text: t('palabra.choose', { query: item.text }) }), list);
  }

  function paint(items) {
    const spanish = getLocale() === 'es';
    const nodes = items.map((item) => {
      if (item.kind === 'word') {
        const chars = item.view.chars.filter((card) => card.strokeCount != null);
        return wordNode(item.view, {
          onWrite: () => openWriter(chars, 0),
          onWriteOne: (card) => openWriter(chars, Math.max(0, chars.findIndex((row) => row.hanzi === card.hanzi))),
        });
      }
      if (item.kind === 'choices') return choicesNode(item, spanish);
      return h('p', { class: 'muted palabra-miss', 'data-role': 'palabra-miss', text: t('palabra.notFound', { query: item.text }) });
    });
    reset(results).append(...nodes);
    state('results');
  }

  async function run(text) {
    const query = String(text ?? '').trim();
    if (!query) { showIdle(); return; }
    const token = ++runToken;
    closeWriter();
    state('loading');
    reset(results).append(h('p', { class: 'muted palabra-loading', 'data-role': 'palabra-loading', text: t('palabra.loading') }));
    try {
      const { items } = await collect(query, { spanish: getLocale() === 'es' });
      if (disposed || token !== runToken) return;
      if (!items.length) { showIdle(); return; }
      paint(items);
    } catch (err) {
      if (disposed || token !== runToken) return;
      console.error('palabra: query failed', err);
      state('error');
      reset(results).append(h('p', { class: 'muted palabra-error', 'data-role': 'palabra-error', text: t('palabra.error') }));
    }
  }

  reset(container).append(
    h('section', { class: 'palabra stack', 'data-role': 'palabra' },
      h('h2', { text: t(titleKey) }),
      h('p', { class: 'muted', text: t('palabra.hint') }),
      form,
      results,
      writer,
    ),
  );

  // `#/learn/palabra?q=你好` (el campo de Inicio) resuelve la palabra al abrir.
  const initial = ctx?.route?.params?.q;
  if (initial) {
    input.value = initial;
    await run(initial);
  } else {
    showIdle();
  }
  if (typeof container.focus === 'function') container.focus({ preventScroll: true });

  return () => {
    disposed = true;
    runToken++;
    closeWriter();
  };
}
