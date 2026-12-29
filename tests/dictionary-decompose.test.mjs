/**
 * «Ver sus hanzis» en el Diccionario (orden de David: «solo quiero palabra pero
 * que se pueda descomponer en hanzis»):
 *  - la tarjeta «Palabra del día» enseña sus hanzis como fichas y un botón que
 *    abre «Descomponer una palabra» con la palabra cargada,
 *  - cualquier palabra de 2+ hanzis de los resultados lleva el mismo botón; una
 *    de un solo hanzi no (ya es su propia ficha),
 *  - el enlace es una ruta normal (`#/learn/palabra?q=…`), así que el botón
 *    atrás del navegador vuelve al diccionario y la pantalla lee el parámetro.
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
import { configure as configureDictionary } from '../src/dictionary.js';
import { configure as configureData } from '../src/data-url.js';
import { parseRoute } from '../src/router.js';
import storage from '../src/storage.js';
import { localDayNumber } from '../src/day.js';
import { WRITTEN_TODAY_KEY } from '../src/learn/palabra-logic.js';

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

const { palabraHref, decomposeControl, writeControl, hanziChips, render } = await import('../src/screens/dictionary.js');

const hrefs = (node) => node.querySelectorAll('a').map((link) => link.getAttribute('href'));
const hanziOf = (node) => [...String(node.textContent)];

/* ------------------------------------------------------------- builders --- */

test('palabraHref apunta a Descomponer con la palabra en la URL', () => {
  assert.equal(palabraHref('没有'), `#/learn/palabra?q=${encodeURIComponent('没有')}`);
  // El router entiende ese enlace: pantalla palabra + parámetro q.
  const route = parseRoute(palabraHref('没有'));
  assert.equal(route.name, 'learn');
  assert.deepEqual(route.segments, ['palabra']);
  assert.equal(route.params.q, '没有');
});

test('decomposeControl: botón en palabras de 2+ hanzis, nada en una de 1', () => {
  const two = decomposeControl('没有');
  assert.ok(two, 'una palabra de dos hanzis se puede descomponer');
  assert.equal(two.getAttribute('href'), palabraHref('没有'));
  assert.equal(two.getAttribute('data-role'), 'dict-decompose');
  assert.equal(two.getAttribute('data-hanzi'), '没有');
  assert.ok(two.textContent.trim(), 'el botón tiene texto');
  assert.ok(two.getAttribute('aria-label').includes('没有'), 'la etiqueta nombra la palabra');

  assert.equal(decomposeControl('好'), null, 'un hanzi suelto no lleva botón');
  assert.equal(decomposeControl(''), null);
  assert.equal(decomposeControl(null), null);
});

test('hanziChips: una ficha por hanzi, cada una abre su ficha', () => {
  const chips = hanziChips('没有');
  const list = chips.querySelectorAll('.dict-wotd-char');
  assert.deepEqual(list.map((chip) => chip.getAttribute('data-hanzi')), ['没', '有']);
  assert.deepEqual(hrefs(chips), [palabraHref('没'), palabraHref('有')]);
  assert.ok(list.every((chip) => chip.getAttribute('lang') === 'zh-Hans'));
});

test('writeControl: abre la escritura con la palabra cargada, solo con 2+ hanzis', () => {
  const write = writeControl('没有');
  assert.ok(write, 'una palabra de dos hanzis se puede escribir');
  assert.equal(write.getAttribute('href'), `${palabraHref('没有')}&write=1`);
  const route = parseRoute(write.getAttribute('href'));
  assert.equal(route.segments[0], 'palabra');
  assert.equal(route.params.q, '没有');
  assert.equal(route.params.write, '1', 'la pantalla abre el recorrido de escritura');
  assert.equal(writeControl('好'), null);
});

/* --------------------------------------------------------------- screen --- */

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

test('la tarjeta «Palabra del día» enseña sus hanzis y abre la descomposición', async () => {
  const container = await mount();
  const card = container.querySelector('.dict-empty-wotd');
  assert.ok(card, 'la tarjeta de la palabra del día sigue en el Diccionario');

  const word = card.querySelector('.dict-empty-wotd-hanzi').textContent;
  assert.ok(hanziOf(card.querySelector('.dict-empty-wotd-hanzi')).length >= 2, `«${word}» tiene 2+ hanzis`);

  const chips = card.querySelectorAll('.dict-wotd-char').map((chip) => chip.getAttribute('data-hanzi'));
  assert.deepEqual(chips, [...word], 'una ficha por hanzi, en orden');
  for (const chip of card.querySelectorAll('.dict-wotd-char')) {
    const target = parseRoute(chip.getAttribute('href'));
    assert.equal(target.segments[0], 'palabra');
    assert.equal(target.params.q, chip.getAttribute('data-hanzi'), 'la ficha abre ese hanzi');
  }

  const button = card.querySelector('.dict-decompose');
  assert.ok(button, 'la tarjeta tiene «Ver sus hanzis»');
  assert.equal(parseRoute(button.getAttribute('href')).params.q, word, 'abre la palabra entera');

  const write = card.querySelector('.dict-write');
  assert.ok(write, 'y «Escribir sus hanzis»');
  assert.equal(write.textContent, 'Escribir sus hanzis');
  const writeRoute = parseRoute(write.getAttribute('href'));
  assert.equal(writeRoute.params.q, word);
  assert.equal(writeRoute.params.write, '1', 'abre el recorrido de escritura ya empezado');
  assert.ok(card.querySelector('.dict-other-word'), '«Otra palabra» para escribir más');
});

test('«Otra palabra» cambia la palabra del día sin recargar la pantalla', async () => {
  const container = await mount();
  const first = container.querySelector('.dict-empty-wotd-hanzi').textContent;
  container.querySelector('.dict-other-word').dispatch('click');
  for (let i = 0; i < 60; i += 1) {
    const now = container.querySelector('.dict-empty-wotd-hanzi');
    if (now && now.textContent !== first) break;
    await dom.tick();
  }
  const second = container.querySelector('.dict-empty-wotd-hanzi').textContent;
  assert.notEqual(second, first, 'otra palabra');
  // Y la tarjeta nueva trae sus propios botones y fichas.
  assert.equal(parseRoute(container.querySelector('.dict-decompose').getAttribute('href')).params.q, second);
  assert.deepEqual(
    container.querySelectorAll('.dict-wotd-char').map((chip) => chip.getAttribute('data-hanzi')),
    [...second],
  );
});

test('«Escrita hoy ✓» cuando la palabra ya se escribió hoy', async () => {
  const container = await mount();
  const word = container.querySelector('.dict-empty-wotd-hanzi').textContent;
  assert.equal(container.querySelector('.dict-wotd-written'), null, 'aún no escrita');
  await storage.set('settings', WRITTEN_TODAY_KEY, { day: localDayNumber(), words: [word] });
  const again = await mount();
  const pill = again.querySelector('.dict-wotd-written');
  assert.ok(pill, 'la tarjeta lo dice');
  assert.equal(pill.textContent, 'Escrita hoy ✓');
  assert.equal(again.querySelector('.dict-empty-wotd-hanzi').textContent, word, 'la misma palabra');
});

test('cada resultado de 2+ hanzis lleva «Ver sus hanzis»; uno de 1 hanzi no', async () => {
  const container = await mount();
  assert.equal(await search(container, '没有'), 'results');

  const rows = container.querySelectorAll('.dict-row');
  assert.ok(rows.length > 0, 'la búsqueda pinta filas');
  for (const row of rows) {
    const word = row.querySelector('.dict-hanzi').textContent;
    const button = row.querySelector('.dict-decompose');
    if ([...word].length >= 2) {
      assert.ok(button, `${word} debería ofrecer «Ver sus hanzis»`);
      assert.equal(parseRoute(button.getAttribute('href')).params.q, word);
    } else {
      assert.equal(button, null, `${word} es un solo hanzi: sin botón`);
    }
  }
  assert.ok(rows.some((row) => row.querySelector('.dict-hanzi').textContent === '没有'));

  // Y con una palabra de un solo hanzi entre los resultados, sigue sin botón.
  assert.equal(await search(container, '好'), 'results');
  const singles = container.querySelectorAll('.dict-row')
    .filter((row) => [...row.querySelector('.dict-hanzi').textContent].length === 1);
  assert.ok(singles.length > 0, 'la búsqueda «好» trae hanzis sueltos');
  assert.ok(singles.every((row) => row.querySelector('.dict-decompose') === null));
});
