/**
 * menu-tonos.test.mjs — the Aprender menu change David asked for, tested on the
 * real screens (behaviour, not source text):
 *
 *   1. Aprender no longer offers «Pares de tonos»: «Entrenador de tonos» takes
 *      its place right after «Tonos y pinyin», once. The old
 *      `#/learn/tone-pairs` route still exists, reachable from the trainer's
 *      setup screen («Ver los 20 pares de tonos»).
 *
 * Drives the screens on the hand-rolled DOM (no browser, no deps).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeDom, byText } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { configure } from '../src/data-url.js';
import * as learnHub from '../src/screens/learn.js';

const LOCALES = new URL('../src/locales/', import.meta.url);
const EN = await loadMergedLocale(LOCALES, 'en');
const ES = await loadMergedLocale(LOCALES, 'es');
registerLocale('en', EN);
registerLocale('es', ES);
setLocale('es');

const settle = async (dom, n = 8) => {
  for (let i = 0; i < n; i += 1) await dom.tick();
};

/** The fake DOM matches classes/ids only; screens mark things with data-*. */
const byArea = (root, area) => root.descendants().find((node) => node.dataset?.area === area);

const fetchStub = async (url) => {
  const u = String(url);
  const json = (value) => ({ ok: true, status: 200, json: async () => value });
  const level = u.match(/lessons\/(hsk\d)\/index\.json/);
  if (level) return json({ level: level[1], title: level[1].toUpperCase(), lessons: [{ id: `${level[1]}-01` }] });
  if (/\/hsk\/\d\.json/.test(u)) return json({ items: [] });
  return json({});
};
configure({ base: 'http://stub.test/data/', fetch: fetchStub });

/** Polls until `pick()` finds something (data loads are async). */
async function waitFor(dom, pick, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    const found = pick();
    if (found) return found;
    await dom.tick();
  }
  return null;
}

test('Aprender paints «Entrenador de tonos» where «Pares de tonos» was, once', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());
  const container = new dom.FakeNode('div');
  await learnHub.render(container, { route: { name: 'learn', segments: [] }, navigate() {} });

  const cards = container.querySelectorAll('.card.field').map((card) => card.dataset.area);
  assert.ok(cards.includes('tone-trainer'), 'the tone trainer is a menu card');
  assert.ok(!cards.includes('tone-pairs'), '«Pares de tonos» is no longer a menu card');
  assert.equal(cards.filter((area) => area === 'tone-trainer').length, 1, 'the trainer is not repeated');
  const index = cards.indexOf('tone-trainer');
  assert.equal(cards[index - 1], 'tones', 'the trainer sits right after «Tonos y pinyin»');

  const trainer = byArea(container, 'tone-trainer');
  assert.equal(trainer.querySelectorAll('span')[0].textContent, 'Entrenador de tonos');
  for (const card of container.querySelectorAll('.card.field')) {
    assert.doesNotMatch(card.querySelectorAll('span')[0].textContent, /Pares de tonos/);
  }

  // The old route is still accepted by the hub (it opens the pairs sheet).
  assert.ok(learnHub.MENU.areas.includes('tone-pairs'), 'the old tone-pairs route still exists');
});

test('the tone trainer setup links to «Ver los 20 pares de tonos»', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());
  const { render } = await import('../src/learn/tone-trainer.js');
  const container = new dom.FakeNode('div');
  const moves = [];
  render(container, {
    route: { name: 'learn', segments: ['tone-trainer'] },
    navigate: (to) => moves.push(to),
  });
  await settle(dom);
  const link = await waitFor(dom, () => byText(container, 'Ver los 20 pares de tonos'));
  assert.ok(link, 'the setup screen offers the pairs sheet');
  link.click();
  assert.deepEqual(moves, ['learn/tone-pairs']);
});
