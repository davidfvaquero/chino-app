/**
 * hsk-data.test.mjs — hallazgo 7 (REVIEW-thermo-pantallas): one loader for the
 * HSK lists, one gloss rule and one download of `audio/index.json`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import storage from '../src/storage.js';
import { configure, resetCache } from '../src/data-url.js';
import { resetAudioCache, speak } from '../src/audio.js';
import { loadHskWords } from '../src/learn/hsk-data.js';
import { normalizeWord, shortGloss } from '../src/learn/exam-gen.js';
import { buildPool } from '../src/learn/tone-trainer-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
const HSK1 = readJson('public/data/hsk/1.json').items;

test('loadHskWords normaliza y etiqueta el nivel', async () => {
  configure({ base: 'https://host/data/', fetch: async (url) => {
    const path = String(url);
    if (path.endsWith('hsk/1.json')) return { ok: true, json: async () => ({ items: HSK1 }) };
    return { ok: false, status: 404, json: async () => ({}) };
  } });
  try {
    const words = await loadHskWords([1, 2]);
    assert.ok(words.length > 100, 'HSK 1 llega entero');
    assert.ok(words.every((word) => word.level === 1), 'solo el nivel que existe');
    const book = words.find((word) => word.hanzi === '书');
    assert.ok(book, '书 está en HSK 1');
    assert.equal(book.english, normalizeWord(HSK1.find((item) => item.hanzi === '书')).english);
    assert.equal(book.english, shortGloss(book.english), 'la glosa ya está limpia');
  } finally {
    resetCache();
    configure({ base: null });
  }
});

test('el entrenador de tonos y el examen dicen el mismo significado', async () => {
  configure({ base: 'https://host/data/', fetch: async (url) => {
    const path = String(url);
    if (path.endsWith('hsk/1.json')) return { ok: true, json: async () => ({ items: HSK1 }) };
    return { ok: false, status: 404, json: async () => ({}) };
  } });
  try {
    const words = await loadHskWords([1]);
    const examWord = normalizeWord(HSK1.find((item) => item.hanzi === '书'));
    const trainerWord = buildPool(words, { ttsAvailable: true }).words.find((word) => word.hanzi === '书');
    assert.ok(trainerWord, 'el entrenador tiene 书');
    assert.equal(trainerWord.english, examWord.english);
    assert.equal(trainerWord.english, 'book');
  } finally {
    resetCache();
    configure({ base: null });
  }
});

test('audio/index.json se pide una sola vez por sesión', async () => {
  resetAudioCache();
  let indexHits = 0;
  const originalFetch = globalThis.fetch;
  globalThis.document = { baseURI: 'https://host/chino-app/' };
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('audio/index.json')) {
      indexHits += 1;
      return { ok: true, json: async () => ({ 书: 'shu.mp3' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const { loadAudioIndex } = await import('../src/audio.js');
    await loadAudioIndex();
    await loadAudioIndex();
    await speak('书'); // speak() also uses the index
    assert.equal(indexHits, 1, 'la caché de audio.js sirve a todo el mundo');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.document;
    resetAudioCache();
    await storage.get('meta', 'noop');
  }
});
