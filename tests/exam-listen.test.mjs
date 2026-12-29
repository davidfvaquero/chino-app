/**
 * exam-listen.test.mjs — hallazgo 3 (REVIEW-thermo-pantallas): a listening
 * question is only offered when it can be heard, and its answer is never
 * written on screen just because the browser has no speechSynthesis.
 *
 * The real exam screen runs on tests/helpers/fake-dom.mjs; `fetch` serves a
 * small HSK-1 list plus an audio index that covers every one of its words, and
 * the browser voice is removed — the exact Firefox-on-Linux / Android-WebView
 * case from the review.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { registerLocale } from '../src/i18n.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { render } from '../src/learn/exam.js';
import { resetAudioCache } from '../src/audio.js';
import { buildExam, isWord, normalizeWord } from '../src/learn/exam-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
registerLocale('en', { exam: readJson('src/locales/en.d/exam.json') });

const WORDS = [
  { hanzi: '爱', pinyin: 'ài', pinyinNumeric: 'ai4', english: 'love' },
  { hanzi: '八', pinyin: 'bā', pinyinNumeric: 'ba1', english: 'eight' },
  { hanzi: '菜', pinyin: 'cài', pinyinNumeric: 'cai4', english: 'dish' },
  { hanzi: '茶', pinyin: 'chá', pinyinNumeric: 'cha2', english: 'tea' },
  { hanzi: '吃', pinyin: 'chī', pinyinNumeric: 'chi1', english: 'eat' },
  { hanzi: '大', pinyin: 'dà', pinyinNumeric: 'da4', english: 'big' },
  { hanzi: '二', pinyin: 'èr', pinyinNumeric: 'er4', english: 'two' },
  { hanzi: '饭', pinyin: 'fàn', pinyinNumeric: 'fan4', english: 'rice' },
  { hanzi: '好', pinyin: 'hǎo', pinyinNumeric: 'hao3', english: 'good' },
  { hanzi: '九', pinyin: 'jiǔ', pinyinNumeric: 'jiu3', english: 'nine' },
  { hanzi: '冷', pinyin: 'lěng', pinyinNumeric: 'leng3', english: 'cold' },
  { hanzi: '六', pinyin: 'liù', pinyinNumeric: 'liu4', english: 'six' },
];

/** Serves the HSK-1 list, empty other levels, and an optional audio index. */
function stubFetch(audioIndex) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/audio/index.json')) return { ok: true, json: async () => audioIndex };
    if (/\/data\/(es\/)?hsk\/1\.json$/.test(path)) return { ok: true, json: async () => ({ items: WORDS }) };
    if (/\/data\/(es\/)?hsk\/[2-6]\.json$/.test(path)) return { ok: true, json: async () => ({ items: [] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return () => { globalThis.fetch = original; };
}

/** Removes the browser voice: only the app's own mp3 files are left. */
function withoutBrowserVoice() {
  const previous = {
    speechSynthesis: globalThis.speechSynthesis,
    SpeechSynthesisUtterance: globalThis.SpeechSynthesisUtterance,
  };
  globalThis.speechSynthesis = undefined;
  globalThis.SpeechSynthesisUtterance = undefined;
  return () => {
    globalThis.speechSynthesis = previous.speechSynthesis;
    globalThis.SpeechSynthesisUtterance = previous.SpeechSynthesisUtterance;
  };
}

/** Advances until the current question is a listening one, or returns null. */
function seekListen(container) {
  const api = container.examApi;
  for (let i = 0; i < 40; i += 1) {
    const state = api.state();
    if (!state.current) return null;
    if (state.current.type === 'listen') return state.current;
    api.answer(null);
    api.next();
  }
  return null;
}

test('sin voz del navegador, el mp3 suena y la respuesta no se escribe (hallazgo 3)', async () => {
  resetAudioCache();
  const dom = installFakeDom();
  const noVoice = withoutBrowserVoice();
  const index = Object.fromEntries(WORDS.map((word) => [word.hanzi, `${word.hanzi}.mp3`]));
  const restoreFetch = stubFetch(index);
  try {
    const container = document.createElement('div');
    await render(container, { navigate() {} });
    container.examApi.start();
    const listen = seekListen(container);
    assert.ok(listen, 'con mp3 sí hay preguntas de escuchar');
    assert.equal(container.querySelectorAll('.exam-notice').length, 0, 'no hay aviso de «sin voz»');
    assert.equal(container.querySelectorAll('.exam-prompt.hanzi').length, 0, 'la respuesta no se pinta');
    assert.equal(container.querySelectorAll('.exam-play').length, 1, 'el botón de escuchar está');
  } finally {
    restoreFetch();
    noVoice();
    dom.restore();
  }
});

test('sin mp3 y sin voz del navegador no se generan preguntas de escuchar (hallazgo 3)', async () => {
  resetAudioCache();
  const dom = installFakeDom();
  const noVoice = withoutBrowserVoice();
  const restoreFetch = stubFetch({});
  try {
    const container = document.createElement('div');
    await render(container, { navigate() {} });
    container.examApi.start();
    assert.equal(seekListen(container), null, 'ninguna pregunta se queda muda');
    assert.equal(container.querySelectorAll('.exam-notice').length, 0);
  } finally {
    restoreFetch();
    noVoice();
    dom.restore();
  }
});

test('buildExam con «playable» solo pregunta por palabras que suenan', () => {
  const words = WORDS.map(normalizeWord).filter(isWord);
  const playable = new Set(['爱', '八', '菜', '茶']);
  const exam = buildExam({ level: 1, seed: 'listen', words, sentences: [], playable: (hanzi) => playable.has(hanzi) });
  const listens = exam.questions.filter((question) => question.type === 'listen');
  assert.ok(listens.length > 0, 'las que suenan sí se preguntan');
  for (const question of listens) assert.ok(playable.has(question.audio), `${question.audio} no suena`);
  const none = buildExam({ level: 1, seed: 'listen', words, sentences: [], playable: () => false });
  assert.equal(none.questions.filter((question) => question.type === 'listen').length, 0);
});
