/**
 * home-order.test.mjs — Home screen layout contract:
 *   1) review + the word field + plan come BEFORE the path (nothing is buried
 *      behind dozens of lesson nodes),
 *   2) only the current level is open; the other levels are folded <details>
 *      whose nodes are not built until opened,
 *   3) currentLevelIndex picks the level that holds the 'current' node.
 *
 * Drives the real render() on the hand-rolled DOM (no browser, no deps).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { configure } from '../src/data-url.js';
import { currentLevelIndex, LEVEL_ORDER } from '../src/screens/home.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';

const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));

/* -------------------------------------------------------- pure: folding --- */

const groupsOf = (progress = {}) =>
  LEVEL_ORDER.map((level) => ({
    level,
    title: level.toUpperCase(),
    nodes: [{ kind: 'lesson', level, id: `${level}-01`, index: 1, title: level, state: progress[level] ?? 'open' }],
  }));

test('currentLevelIndex is the level holding the current node', () => {
  const groups = groupsOf({ hsk1: 'done', hsk2: 'current' });
  assert.equal(currentLevelIndex(groups), 1);
  assert.equal(currentLevelIndex(groupsOf({ hsk1: 'current' })), 0);
});

test('currentLevelIndex falls back to the last level when nothing is current', () => {
  const groups = groupsOf({ hsk1: 'done', hsk2: 'done' });
  assert.equal(currentLevelIndex(groups), groups.length - 1);
  assert.equal(currentLevelIndex([]), 0);
});

/* ------------------------------------------------- render: order + folding */

const fetchStub = async (url) => {
  const u = String(url);
  const json = (value) => ({ ok: true, status: 200, json: async () => value });
  const levelIndex = u.match(/lessons\/(hsk\d)\/index\.json/);
  if (levelIndex) {
    const level = levelIndex[1];
    return json({ level, title: level.toUpperCase(), lessons: [{ id: `${level}-01` }, { id: `${level}-02` }, { id: `${level}-03` }] });
  }
  if (u.includes('hsk/1.json')) {
    return json({ items: [{ hanzi: '你好', trad: '你好', pinyin: 'nǐ hǎo', pinyinNumeric: 'ni3hao3', english: 'hello' }] });
  }
  if (u.includes('plan/hsk1-30d.json')) {
    return json({ days: [{ day: 1, titleKey: 'plan.day.title', tasks: [{ type: 'review' }] }] });
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

test('Home renders review and the word field before the path, path last before More', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });

    const { render } = await import('../src/screens/home.js');
    const container = new dom.FakeNode('div');
    await render(container, { navigate() {} });

    const blocks = container.querySelector('.home').children.map((node) => node.dataset.role ?? node.className.split(' ')[0]);
    // The 30-day plan card is gone: the lesson path is the only guided path.
    const order = ['path-top', 'review', 'anki', 'palabra', 'path', 'path-more'];
    assert.deepEqual(blocks, order, `Home order must be ${order.join(' > ')}`);

    // The review card and the word field are before the path, so the first
    // screen shows them without scrolling past the lesson nodes.
    assert.ok(blocks.indexOf('review') < blocks.indexOf('path'), 'review before path');
    assert.ok(blocks.indexOf('palabra') < blocks.indexOf('path'), 'word field before path');
    assert.ok(!blocks.includes('plan'), 'no plan card on Home any more');
    // The word of the day is gone: no daily card, and the field leads to the
    // word breakdown screen.
    assert.ok(!blocks.includes('wotd'), 'no word-of-the-day card any more');
    const field = container.querySelector('.home-palabra').querySelector('input');
    assert.ok(field, 'Home has a word text field');
    assert.equal(field.getAttribute('type'), 'text');
  } finally {
    dom.restore();
  }
});

test('the Home word field opens the word breakdown screen with what was typed', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });

    const { render } = await import('../src/screens/home.js');
    const container = new dom.FakeNode('div');
    const moves = [];
    await render(container, { navigate: (path) => moves.push(path) });

    const card = container.querySelector('.home-palabra');
    card.querySelector('input').value = '你好';
    card.querySelector('form').dispatch('submit', { preventDefault() {} });
    assert.deepEqual(moves, [`learn/palabra?q=${encodeURIComponent('你好')}`]);

    // Empty field: still opens the screen, it asks for a word there.
    card.querySelector('input').value = '  ';
    card.querySelector('form').dispatch('submit', { preventDefault() {} });
    assert.deepEqual(moves.at(-1), 'learn/palabra');
  } finally {
    dom.restore();
  }
});

test('only the current level is open; the others are folded with no nodes until opened', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });

    const { render } = await import('../src/screens/home.js');
    const container = new dom.FakeNode('div');
    await render(container, { navigate() {} });

    const nav = container.querySelector('.path');
    const children = nav.children;
    assert.equal(children.length, LEVEL_ORDER.length, 'one block per level');

    // First (no progress): hsk1 is the current level, rendered open as a section.
    assert.equal(children[0].tagName, 'section');
    assert.ok(children[0].querySelector('.path-nodes'), 'the current level renders its nodes');

    // Every other level is a closed <details> with no nodes yet.
    for (const folded of children.slice(1)) {
      assert.equal(folded.tagName, 'details');
      assert.ok(folded.classList.contains('path-level-fold'));
      assert.ok(!folded.querySelector('.path-nodes'), 'folded level must not render nodes before opening');
    }

    // Opening a folded level builds its nodes (lazy), review nodes keep 'Repaso'.
    const folded = children[1];
    folded.open = true;
    folded.dispatch('toggle');
    assert.ok(folded.querySelector('.path-nodes'), 'opening a level builds its nodes');
    const labels = folded.querySelectorAll('.path-node-review-label').map((n) => n.textContent.trim());
    assert.ok(labels.length > 0 && labels.every((l) => l.startsWith('Review')), 'review nodes keep their label');
  } finally {
    dom.restore();
  }
});
