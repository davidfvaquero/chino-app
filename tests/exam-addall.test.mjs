/**
 * exam-addall.test.mjs — hallazgo 9 (REVIEW-thermo-pantallas): «Añadir todos
 * los fallos» reads the deck once for the whole batch, the button cannot be
 * tapped twice and a failure leaves it usable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { registerLocale } from '../src/i18n.js';
import storage from '../src/storage.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { render } from '../src/learn/exam.js';
import { resetAudioCache } from '../src/audio.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
registerLocale('en', readJson('src/locales/en.d/exam.json'));

const WORDS = Array.from({ length: 20 }, (_, i) => ({
  hanzi: '一二三四五六七八九十'.at(i % 10).padEnd(1),
  pinyin: `p${i}`,
  pinyinNumeric: `p${i}1`,
  english: `meaning ${i}`,
}));

function stubFetch() {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/audio/index.json')) return { ok: true, json: async () => ({}) };
    if (/\/data\/(es\/)?hsk\/1\.json$/.test(path)) return { ok: true, json: async () => ({ items: WORDS }) };
    if (/\/data\/(es\/)?hsk\/[2-6]\.json$/.test(path)) return { ok: true, json: async () => ({ items: [] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return () => { globalThis.fetch = original; };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Answers every question wrong, reaching the result screen. */
function failEverything(container) {
  const api = container.examApi;
  api.start();
  for (let i = 0; i < 40; i += 1) {
    const state = api.state();
    if (state.phase !== 'question') break;
    api.answer('__mal__');
    api.next();
  }
  return api.state();
}

test('«Añadir todos» lee el mazo una vez y no se puede pulsar dos veces (hallazgo 9)', async () => {
  resetAudioCache();
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const originalList = storage.list;
  let lists = 0;
  storage.list = async (store, ...rest) => {
    if (store === 'srs') lists += 1;
    return originalList.call(storage, store, ...rest);
  };
  try {
    const container = document.createElement('div');
    await render(container, { navigate() {} });
    const result = failEverything(container);
    assert.equal(result.phase, 'result');
    assert.ok(result.result.wrong.length >= 5, 'hay fallos que añadir');

    const before = lists;
    const button = container.querySelector('.exam-add-all');
    assert.ok(button, 'the add-all button');
    button.click();
    button.click(); // a double tap must not start a second batch
    await tick();
    await tick();
    assert.equal(lists - before, 1, 'una sola lectura del mazo para todo el lote');
    assert.equal(button.disabled, true);
    assert.match(button.textContent, /Added \d+ cards/);
  } finally {
    storage.list = originalList;
    restoreFetch();
    dom.restore();
  }
});

test('si añadir falla, el botón deja reintentar (hallazgo 9)', async () => {
  resetAudioCache();
  const dom = installFakeDom();
  const restoreFetch = stubFetch();
  const originalList = storage.list;
  try {
    const container = document.createElement('div');
    await render(container, { navigate() {} });
    failEverything(container);
    storage.list = async () => { throw new Error('indexeddb se cerró'); };
    const button = container.querySelector('.exam-add-all');
    button.click();
    await tick();
    await tick();
    assert.equal(button.disabled, false, 'el botón vuelve a estar activo');
    assert.equal(button.textContent, 'Try again');
  } finally {
    storage.list = originalList;
    restoreFetch();
    dom.restore();
  }
});
