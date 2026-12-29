/**
 * «Añadida» en el Diccionario pregunta con LA MISMA identidad que el botón
 * escribe (hallazgo N6 de la revisión thermo de Anki, ronda 4).
 *
 * Antes la fila preguntaba `added.has(entry)` con el resultado de la búsqueda
 * (`toResult`: `pinyinTone`/`pinyinNum`), pero la regla de identidad solo lee
 * `pinyin`/`pinyinNumeric`. Sin lectura, la regla casa por hanzi, así que con
 * 好 hǎo en el mazo la ficha de 好 hào salía «Añadida» y su botón quedaba
 * bloqueado. Ahora la fila construye una sola entrada (`reviewEntryFrom`, la
 * misma forma que se escribe) y la usa para preguntar y para añadir.
 *
 * Renderiza la pantalla real en el DOM falso y sirve public/data desde disco:
 * sin navegador y sin red.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { configure as configureDictionary, search as dictSearch } from '../src/dictionary.js';
import { configure as configureData } from '../src/data-url.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');

/** Sirve public/data como si fuese la red. */
async function fileFetch(url) {
  const text = String(url);
  const at = text.indexOf('/data/');
  const rel = at >= 0 ? text.slice(at + 6) : text.replace(/^\/?data\//, '');
  const body = await fs.promises.readFile(path.join(DATA, rel), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(body) };
}

const dom = installFakeDom();

before(async () => {
  globalThis.fetch = fileFetch;
  configureDictionary({ fetch: fileFetch });
  configureData({ base: 'http://localhost/data/', fetch: fileFetch });
  registerLocale('es', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'es'));
  registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
  setLocale('es');
});

after(() => dom.restore());

const { render } = await import('../src/screens/dictionary.js');
const { addToReview, listCards } = await import('../src/srs.js');

/* --------------------------------------------------------------- helpers --- */

async function mount() {
  const container = new dom.FakeNode('div');
  await render(container, { route: { params: {} }, navigate() {} });
  return container;
}

/** Escribe en el buscador y espera a que la pantalla pinte el resultado. */
async function search(container, query) {
  const form = container.querySelector('.dict-search');
  form.querySelector('input').value = query;
  form.dispatch('submit', { preventDefault() {} });
  for (let i = 0; i < 400; i += 1) {
    const state = container.dataset.state;
    if (state === 'results' || state === 'none' || state === 'error') return state;
    await dom.tick();
  }
  return 'timeout';
}

/**
 * Las filas de un hanzi, con su lectura y su botón «Añadir». La lectura se lee
 * del resultado real de la búsqueda (la fila lleva `data-id`), no del markup de
 * la fila: el DOM falso no pinta el HTML del pinyin.
 */
const rowsOf = async (container, hanzi, query) => {
  const entries = new Map((await dictSearch(query)).map((entry) => [String(entry.id), entry]));
  return container
    .querySelectorAll('.dict-row')
    .map((row) => ({
      hanzi: row.querySelector('.dict-hanzi')?.textContent ?? '',
      pinyin: entries.get(row.getAttribute('data-id'))?.pinyinTone ?? '',
      button: row.querySelector('.dict-add'),
    }))
    .filter((row) => row.hanzi === hanzi);
};

// The fake DOM keeps `disabled` and `dataset.added` the way a browser would
// expose them (attribute when set at creation, property when changed later),
// so read both sides of each.
const isDisabled = (button) => button.disabled === true || button.getAttribute('disabled') !== undefined;
const addedFlag = (button) => button.dataset.added ?? button.getAttribute('data-added');

/** «Añadida» = botón bloqueado y con el texto de añadida. */
const isShownAdded = (button) =>
  isDisabled(button) && addedFlag(button) === 'true' && button.textContent === 'Añadida ✓';

/* ----------------------------------------------------------------- tests --- */

test('con 好 hǎo en el mazo, la ficha de 好 hào NO sale «Añadida» y su botón está habilitado', async () => {
  await addToReview({ hanzi: '好', pinyin: 'hǎo', pinyinNumeric: 'hao3', english: ['good'] });
  const container = await mount();
  assert.equal(await search(container, 'hao'), 'results');

  const rows = await rowsOf(container, '好', 'hao');
  const hao3 = rows.find((row) => row.pinyin === 'hǎo');
  const hao4 = rows.find((row) => row.pinyin === 'hào');
  assert.ok(hao3, 'la búsqueda «hao» trae 好 hǎo');
  assert.ok(hao4, 'la búsqueda «hao» trae 好 hào');

  assert.ok(isShownAdded(hao3.button), '好 hǎo está en el mazo: sale «Añadida»');
  assert.equal(isDisabled(hao4.button), false, '好 hào es otra lectura: el botón se puede pulsar');
  assert.equal(addedFlag(hao4.button), 'false');
  assert.equal(hao4.button.textContent, 'Añadir al repaso');
});

test('lo mismo con 长, 行, 还, 了 y 得: solo sale «Añadida» la lectura guardada', async () => {
  // Una lectura de cada carácter en el mazo; la otra tiene que poder añadirse.
  const seeded = [
    { hanzi: '长', pinyin: 'cháng', pinyinNumeric: 'chang2', other: 'zhǎng' },
    { hanzi: '行', pinyin: 'xíng', pinyinNumeric: 'xing2', other: 'háng' },
    { hanzi: '还', pinyin: 'hái', pinyinNumeric: 'hai2', other: 'huán' },
    { hanzi: '了', pinyin: 'le', pinyinNumeric: 'le5', other: 'liǎo' },
    { hanzi: '得', pinyin: 'dé', pinyinNumeric: 'de2', other: 'děi' },
  ];
  for (const word of seeded) {
    await addToReview({ hanzi: word.hanzi, pinyin: word.pinyin, pinyinNumeric: word.pinyinNumeric });
  }

  const container = await mount();
  for (const word of seeded) {
    // Buscar el hanzi enseña sus lecturas en el diccionario.
    assert.equal(await search(container, word.hanzi), 'results', `búsqueda «${word.hanzi}»`);
    const rows = await rowsOf(container, word.hanzi, word.hanzi);
    const mine = rows.filter((row) => row.pinyin === word.pinyin);
    const others = rows.filter((row) => row.pinyin === word.other);
    assert.ok(mine.length > 0, `${word.hanzi} ${word.pinyin} sale en la búsqueda`);
    assert.ok(others.length > 0, `${word.hanzi} ${word.other} sale en la búsqueda`);

    for (const row of mine) {
      assert.ok(isShownAdded(row.button), `${word.hanzi} ${word.pinyin} está en el mazo: «Añadida»`);
    }
    for (const row of others) {
      assert.equal(
        isDisabled(row.button),
        false,
        `${word.hanzi} ${word.other} es otra lectura: el botón sigue vivo`,
      );
      assert.equal(addedFlag(row.button), 'false');
      assert.equal(row.button.textContent, 'Añadir al repaso');
    }
  }
});

test('añadir 好 hào desde el diccionario crea una segunda tarjeta y luego sale «Añadida»', async () => {
  const before = (await listCards()).filter((card) => card.hanzi === '好');
  assert.equal(before.length, 1, 'el mazo ya tiene 好 hǎo');

  const container = await mount();
  assert.equal(await search(container, 'hao'), 'results');
  const hao4 = (await rowsOf(container, '好', 'hao')).find((row) => row.pinyin === 'hào');
  assert.ok(hao4);
  assert.equal(isDisabled(hao4.button), false);

  hao4.button.dispatch('click');
  for (let i = 0; i < 200; i += 1) {
    if (hao4.button.textContent === 'Añadida ✓') break;
    await dom.tick();
  }
  assert.equal(hao4.button.textContent, 'Añadida ✓');
  assert.equal(addedFlag(hao4.button), 'true');

  // Dos tarjetas de 好, una por lectura: los tonos siguen separando.
  const cards = (await listCards()).filter((card) => card.hanzi === '好');
  assert.equal(cards.length, 2, '好 hào entra como tarjeta propia');
  assert.deepEqual(
    cards.map((card) => card.pinyin).sort(),
    ['hào', 'hǎo'],
    'una tarjeta por lectura, sin pisar la de hǎo',
  );

  // Y al volver a buscar, la ficha de hào ya nace «Añadida».
  const again = await mount();
  assert.equal(await search(again, 'hao'), 'results');
  const hao4Again = (await rowsOf(again, '好', 'hao')).find((row) => row.pinyin === 'hào');
  assert.ok(isShownAdded(hao4Again.button), 'ahora sí está añadida');
});
