/**
 * session.test.mjs — «Sesión de hoy» (src/learn/session-logic.js + the chained
 * screen src/learn/session.js).
 *
 * Pure part: deterministic picks per day, the block state machine
 * (done / skipped / pending), resume on the same day, fresh session on a new
 * day and the 15-20 minute estimate.
 *
 * Screen part: the real render() on the hand-rolled DOM (no browser, no deps):
 * review (nothing due) -> five new words -> dialogue -> summary -> Home.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { configure } from '../src/data-url.js';
import { localDayKey } from '../src/day.js';
import storage from '../src/storage.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import {
  BLOCKS,
  NEW_COUNT,
  sessionKey,
  pickNewWords,
  pickListening,
  emptySession,
  normalizeSession,
  nextBlock,
  stepNumber,
  markBlock,
  skipBlock,
  summary,
  estimateMinutes,
} from '../src/learn/session-logic.js';

const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));

/* ------------------------------------------------------------ pure logic -- */

const words = Array.from({ length: 150 }, (_, i) => ({ hanzi: `w${i}`, pinyin: 'x', english: 'y' }));

test('new words: five, deterministic per day, a different five the next day', () => {
  const day = 20700;
  const today = pickNewWords(words, day);
  assert.equal(today.length, NEW_COUNT);
  assert.deepEqual(
    today.map((w) => w.hanzi),
    pickNewWords(words, day).map((w) => w.hanzi),
  );
  assert.deepEqual(
    today.map((w) => w.hanzi),
    pickNewWords([...words], day).map((w) => w.hanzi),
    'same day -> same words, whatever the array identity',
  );
  const tomorrow = pickNewWords(words, day + 1).map((w) => w.hanzi);
  assert.notDeepEqual(tomorrow, today.map((w) => w.hanzi));
  assert.equal(new Set(today.map((w) => w.hanzi)).size, NEW_COUNT, 'no repeated word');
  // A short list wraps around without repeating.
  const short = pickNewWords(words.slice(0, 3), day);
  assert.equal(short.length, 3);
  assert.deepEqual(pickNewWords([], day), []);
  assert.deepEqual(pickNewWords(words, day, 0), pickNewWords(words, day, 1));
});

test('the listening dialogue is deterministic per day and wraps', () => {
  const entries = [{ id: 'dialogue-01' }, { id: 'dialogue-02' }, { id: 'dialogue-03' }];
  assert.equal(pickListening(entries, 5).id, 'dialogue-03');
  assert.equal(pickListening(entries, 5).id, pickListening(entries, 5).id);
  assert.equal(pickListening(entries, 7).id, 'dialogue-02');
  assert.equal(pickListening([], 5), null);
});

test('sessionKey names the local day', () => {
  assert.equal(sessionKey('2026-12-29'), 'session:2026-12-29');
});

test('a session from another day is ignored (fresh session)', () => {
  const saved = { day: '2026-12-28', status: { review: 'done' }, startedAt: 1, finishedAt: 2 };
  const fresh = normalizeSession(saved, '2026-12-29');
  assert.deepEqual(fresh, emptySession('2026-12-29'));
  assert.equal(nextBlock(fresh), 'review');
  assert.deepEqual(normalizeSession(null, '2026-12-29'), emptySession('2026-12-29'));
});

test('blocks advance in order; skipped counts as settled; the summary is last', () => {
  let state = emptySession('2026-12-29');
  assert.equal(nextBlock(state), 'review');
  assert.equal(stepNumber(state), 1);
  state = markBlock(state, 'review', 'done', 1000);
  assert.equal(state.startedAt, 1000, 'the first block starts the clock');
  assert.equal(nextBlock(state), 'new');
  assert.equal(stepNumber(state), 2);
  state = skipBlock(state, 'new', 2000);
  assert.equal(state.status.new, 'skipped');
  assert.equal(nextBlock(state), 'listen');
  state = markBlock(state, 'listen', 'done', 3000);
  assert.equal(nextBlock(state), 'summary');
  assert.equal(stepNumber(state), 4);
  assert.equal(state.finishedAt, 3000);
  // Unknown blocks and statuses change nothing.
  assert.equal(markBlock(state, 'nope', 'done', 4000), state);
  assert.equal(markBlock(state, 'review', 'half', 4000).status.review, 'done');
});

test('a half-done session resumes on the first pending block', () => {
  const saved = { day: '2026-12-29', status: { review: 'done', new: 'skipped' }, startedAt: 10, finishedAt: null };
  const state = normalizeSession(saved, '2026-12-29');
  assert.equal(nextBlock(state), 'listen');
  assert.equal(stepNumber(state), 3);
});

test('summary reports elapsed minutes, done and skipped blocks', () => {
  let state = emptySession('2026-12-29');
  state = markBlock(state, 'review', 'done', 0);
  state = skipBlock(state, 'new', 8 * 60000);
  state = markBlock(state, 'listen', 'done', 17 * 60000);
  const info = summary(state, 17 * 60000 + 10_000);
  assert.equal(info.minutes, 17);
  assert.deepEqual(info.done, ['review', 'listen']);
  assert.deepEqual(info.skipped, ['new']);
  assert.equal(summary(emptySession('2026-12-29'), 0).minutes, 0);
  assert.equal(BLOCKS.length, 3);
});

test('the estimate stays in the 15-20 minute window of the task', () => {
  assert.equal(estimateMinutes({ due: 20 }), 20);
  assert.equal(estimateMinutes({ due: 5 }), 17);
  assert.ok(estimateMinutes({ due: 1 }) >= 15);
  assert.ok(estimateMinutes({ due: 200 }) <= 20);
  assert.equal(estimateMinutes({ due: 0, newCount: 0, listen: false }), 0);
});

/* --------------------------------------------------------------- screen -- */

const fetchStub = async (url) => {
  const u = String(url);
  const json = (value) => ({ ok: true, status: 200, json: async () => value });
  if (u.includes('lessons/hsk1/index.json')) {
    return json({ level: 'hsk1', title: 'HSK 1', lessons: [{ id: 'hsk1-01', title: 'One' }] });
  }
  if (u.includes('hsk/1.json')) {
    return json({
      items: [
        { hanzi: '你好', pinyin: 'nǐ hǎo', english: 'hello' },
        { hanzi: '谢谢', pinyin: 'xiè xie', english: 'thanks' },
        { hanzi: '再见', pinyin: 'zài jiàn', english: 'goodbye' },
        { hanzi: '水', pinyin: 'shuǐ', english: 'water' },
        { hanzi: '茶', pinyin: 'chá', english: 'tea' },
        { hanzi: '猫', pinyin: 'māo', english: 'cat' },
      ],
    });
  }
  if (u.endsWith('dialogues/index.json')) {
    return json([{ id: 'dialogue-01', title: '你好！', level: 'hsk1' }]);
  }
  if (u.endsWith('dialogues/dialogue-01.json')) {
    return json({
      id: 'dialogue-01',
      title: '你好！',
      level: 'hsk1',
      lines: [
        { speaker: 'A', zh: '你好！', pinyin: 'Nǐ hǎo!', en: 'Hello!' },
        { speaker: 'B', zh: '你好！', pinyin: 'Nǐ hǎo!', en: 'Hello!' },
      ],
    });
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const byRole = (root, role) => root.descendants().find((n) => n.dataset?.role === role) ?? null;

/** Polls `fn` with zero-delay ticks until it returns a truthy value. */
async function waitFor(fn, dom, attempts = 60) {
  for (let i = 0; i < attempts; i += 1) {
    const value = await fn();
    if (value) return value;
    await dom.tick();
  }
  return null;
}

test('the session chains review -> five new words -> dialogue -> summary -> Home', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });
    await storage.remove('progress', sessionKey(localDayKey()));

    const { render } = await import('../src/learn/session.js');
    const container = new dom.FakeNode('div');
    let went = null;
    const cleanup = await render(container, { navigate: (path) => { went = path; } });
    assert.equal(typeof cleanup, 'function');

    // Nothing is due, so the review block settles itself: the session opens on
    // the five new words of the current level (hsk1).
    const list = await waitFor(() => {
      const words = container.querySelectorAll('.sess-word');
      return words.length === 5 ? words : null;
    }, dom);
    assert.ok(list, 'five new words rendered');
    const step = container.querySelector('.sess-step');
    assert.match(step.textContent, /Step 2 of 4/, 'the review block came first');

    // Finish the words: they go to the review deck and the dialogue opens.
    byRole(container, 'session-new-done').click();
    const playAll = await waitFor(() => byRole(container, 'session-play-all'), dom);
    assert.ok(playAll, 'dialogue block rendered');
    assert.equal(container.querySelectorAll('.sess-line').length, 2, 'two dialogue lines');

    // Skipping is allowed and lands on the summary.
    byRole(container, 'session-listen-done').click();
    const home = await waitFor(() => byRole(container, 'session-home'), dom);
    assert.ok(home, 'summary rendered');
    assert.ok(byRole(container, 'session-minutes'), 'summary shows the minutes');
    assert.ok(byRole(container, 'session-streak'), 'summary shows the streak');

    home.click();
    assert.equal(went, 'home', 'the summary returns to Home');
  } finally {
    dom.restore();
  }
});

test('a block can be skipped on demand and the session resumes after a reload', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });
    await storage.remove('progress', sessionKey(localDayKey()));

    const { render } = await import('../src/learn/session.js');
    const first = new dom.FakeNode('div');
    await render(first, { navigate() {} });
    const skip = await waitFor(() => byRole(first, 'session-skip'), dom);
    assert.ok(skip, 'a skip button on every block');
    skip.click();

    // Same day, second render: the skipped block is remembered and the session
    // does not start over.
    const second = new dom.FakeNode('div');
    await render(second, { navigate() {} });
    const step = await waitFor(() => second.querySelector('.sess-step'), dom);
    assert.ok(step);
    assert.match(step.textContent, /Step 2 of 4/, 'resumes on the next block, not step 1');
  } finally {
    dom.restore();
  }
});

test('the session texts exist in both locales (no English fallback in es)', async () => {
  const locales = new URL('../src/locales/', import.meta.url);
  const get = (dict, key) => key.split('.').reduce((o, k) => o?.[k], dict);
  const keys = [
    'session.title',
    'session.step',
    'session.skip',
    'session.skipAria',
    'session.audio',
    'session.block.review',
    'session.block.new',
    'session.block.listen',
    'session.review.show',
    'session.review.remaining',
    'session.new.title',
    'session.new.done',
    'session.listen.playAll',
    'session.listen.done',
    'session.summary.title',
    'session.summary.minutes.one',
    'session.summary.minutes.other',
    'session.summary.streak.one',
    'session.summary.streak.other',
    'session.summary.skipped',
    'session.summary.home',
    'home.session.go',
    'home.session.hint',
  ];
  for (const code of ['en', 'es']) {
    const dict = await loadMergedLocale(locales, code);
    for (const key of keys) assert.equal(typeof get(dict, key), 'string', `${code}: missing ${key}`);
  }
  const es = await loadMergedLocale(locales, 'es');
  assert.equal(get(es, 'session.title'), 'Sesión de hoy');
  assert.equal(get(es, 'home.session.go'), 'Sesión de hoy');
  // The shard of the module is not stale against the English one.
  const enShard = readJson(new URL('../src/locales/en.d/session.json', import.meta.url));
  const esShard = readJson(new URL('../src/locales/es.d/session.json', import.meta.url));
  assert.deepEqual(Object.keys(esShard.session), Object.keys(enShard.session));
});
