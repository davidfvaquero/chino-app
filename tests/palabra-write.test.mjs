/**
 * «Escribir sus hanzis» (orden de David: «que la palabra del día se pueda
 * descomponer en hanzis y poder escribir esos hanzis para memorizarlos mejor»).
 *
 * Comportamiento real de la pantalla «Descomponer una palabra» con
 * `&write=1` (lo que abre el botón de la tarjeta del diccionario):
 *  - el recorrido de escritura empieza solo, hanzi a hanzi (1/2, 2/2…),
 *  - al acabar: «Añadir la palabra y sus hanzis al repaso», «Repetir en modo
 *    Solo» y «Volver a la palabra del día», y la palabra queda «Escrita hoy»,
 *  - cada hanzi terminado suma en su contador («Escrito N veces»).
 *
 * DOM falso + datos reales de public/data: sin navegador y sin red.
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
import { listCards } from '../src/srs.js';
import storage from '../src/storage.js';
import { localDayNumber } from '../src/day.js';
import { isWrittenToday, writtenTimes, WRITTEN_TODAY_KEY } from '../src/learn/palabra-logic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');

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
  registerLocale('es', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'es'));
  registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
  setLocale('es');
});

after(() => dom.restore());

const { render } = await import('../src/learn/palabra.js');

async function mount(params) {
  const container = new dom.FakeNode('div');
  const moves = [];
  await render(container, { route: { params }, navigate: (path) => moves.push(path) });
  return { container, moves };
}

/** El panel de escritura (el segundo `.palabra-writer` del DOM falso no existe:
 *  el host y el panel comparten clase, así que se baja a mano). */
const writerPanel = (container) => container.querySelector('.palabra-writer').children[0];

/** Espera a que el lienzo del hanzi actual esté montado. */
async function canvasOf(container) {
  for (let i = 0; i < 50; i += 1) {
    const canvas = writerPanel(container).querySelector('canvas');
    if (canvas) return canvas;
    await dom.tick();
  }
  return null;
}

/**
 * Escribe el hanzi actual con el teclado (Enter = el trazo correcto) hasta que
 * aparece «Siguiente», que es la señal de hanzi terminado.
 */
async function completeCurrent(container) {
  const next = container.querySelector('.palabra-next');
  for (let i = 0; i < 80 && next.hidden; i += 1) {
    const canvas = await canvasOf(container);
    if (!canvas) { await dom.tick(); continue; }
    canvas.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    await dom.tick();
  }
  return !next.hidden;
}

/* ------------------------------------------------------------------ flujo -- */

test('&write=1 abre el recorrido de escritura sin pasos intermedios', async () => {
  const { container } = await mount({ q: '没有', write: '1' });
  const panel = writerPanel(container);
  assert.ok(panel, 'el panel de escritura está montado al abrir');
  assert.equal(panel.querySelector('h3').textContent, 'Escribiendo 没 (1/2)');
  assert.ok(await canvasOf(container), 'hay lienzo para el primer hanzi');
  const select = panel.querySelector('select');
  assert.equal(select.value, 'guided', 'empieza en Guiado y se puede cambiar');
});

test('sin &write=1 la pantalla no abre el recorrido', async () => {
  const { container } = await mount({ q: '没有' });
  assert.equal(writerPanel(container), undefined, 'no hay panel de escritura');
  assert.ok(container.querySelector('.palabra-write-all'), 'el botón de siempre sigue');
});

test('al acabar los dos hanzis: resumen, repaso, Solo y vuelta a la tarjeta', async () => {
  const { container, moves } = await mount({ q: '没有', write: '1' });

  // 1/2
  assert.ok(await completeCurrent(container), 'primer hanzi terminado');
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();
  // 2/2
  assert.ok(await completeCurrent(container), 'segundo hanzi terminado');
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();
  await dom.tick();

  const summary = container.querySelector('.palabra-summary');
  assert.ok(summary, 'hay resumen al terminar');
  assert.match(summary.textContent, /Has escrito 没, 有/);
  assert.equal(container.querySelector('.palabra-written-today').textContent, 'Escrita hoy ✓');

  const add = container.querySelector('.palabra-add-written');
  assert.equal(add.textContent, 'Añadir la palabra y sus hanzis al repaso');
  assert.equal(container.querySelector('.palabra-repeat-solo').textContent, 'Repetir en modo Solo');
  const back = container.querySelector('.palabra-back-card');
  assert.equal(back.textContent, 'Volver a la palabra del día');
  back.dispatch('click');
  assert.deepEqual(moves, ['dictionary'], 'el botón atrás lleva al diccionario');

  // La tarjeta del diccionario sabrá que ya se escribió hoy.
  const record = await storage.get('settings', WRITTEN_TODAY_KEY);
  assert.ok(isWrittenToday(record, '没有', localDayNumber()), 'la palabra queda escrita hoy');

  // «Escrito N veces» en la ficha de cada hanzi.
  const lines = container.querySelectorAll('.palabra-char-written');
  assert.deepEqual(lines.map((line) => line.getAttribute('data-hanzi')), ['没', '有']);
  assert.ok(lines.every((line) => line.textContent === 'Escrito 1 vez' && line.hidden === false));
  const counts = await storage.get('progress', 'hanziWrites');
  assert.equal(writtenTimes(counts, '没'), 1);
  assert.equal(writtenTimes(counts, '有'), 1);
});

test('«Repetir en modo Solo» repite la palabra entera sin ayuda', async () => {
  const { container } = await mount({ q: '没有', write: '1' });
  // Recorrido completo (los contadores ya están del test anterior).
  assert.ok(await completeCurrent(container));
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();
  assert.ok(await completeCurrent(container));
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();

  container.querySelector('.palabra-repeat-solo').dispatch('click');
  await dom.tick();
  const panel = container.querySelector('.palabra-writer');
  assert.equal(panel.querySelector('select').value, 'solo', 'la segunda vuelta es en Solo');
  assert.equal(panel.querySelector('h3').textContent, 'Escribiendo 没 (1/2)');
});

test('«Añadir la palabra y sus hanzis al repaso» es idempotente', async () => {
  const before = (await listCards()).length;
  const { container } = await mount({ q: '没有', write: '1' });
  assert.ok(await completeCurrent(container));
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();
  assert.ok(await completeCurrent(container));
  container.querySelector('.palabra-next').dispatch('click');
  await dom.tick();

  const add = container.querySelector('.palabra-add-written');
  add.dispatch('click');
  for (let i = 0; i < 40 && add.disabled; i += 1) await dom.tick();
  assert.equal(add.textContent, 'Añadidos al repaso ✓');

  const cards = await listCards();
  const hanzi = cards.map((card) => card.hanzi ?? card.simp);
  assert.ok(hanzi.includes('没有'), 'la palabra entra al repaso');
  assert.ok(hanzi.includes('没') && hanzi.includes('有'), 'y sus dos hanzis');
  assert.equal(cards.length, before + 3, 'una vez, no dos');
});
