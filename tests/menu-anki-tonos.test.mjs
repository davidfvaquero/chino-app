/**
 * menu-anki-tonos.test.mjs — the two menu changes David asked for, tested on
 * the real screens (behaviour, not source text):
 *
 *   1. Aprender no longer offers «Pares de tonos»: «Entrenador de tonos» takes
 *      its place right after «Tonos y pinyin», once. The old
 *      `#/learn/tone-pairs` route still exists, reachable from the trainer's
 *      setup screen («Ver los 20 pares de tonos»).
 *   2. Importing Anki decks is one tap away: a button on the almost-empty
 *      Review screen, a dismissible card on Home (the X is remembered) and a
 *      «Mazos de Anki» tile in Aprender › Practica. All three go to
 *      `extras/anki`.
 *
 * Drives the screens on the hand-rolled DOM (no browser, no deps).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeDom, byText } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { configure } from '../src/data-url.js';
import storage from '../src/storage.js';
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
const byRole = (root, role) => root.descendants().find((node) => node.dataset?.role === role);
const byArea = (root, area) => root.descendants().find((node) => node.dataset?.area === area);

const fetchStub = async (url) => {
  const u = String(url);
  const json = (value) => ({ ok: true, status: 200, json: async () => value });
  const level = u.match(/lessons\/(hsk\d)\/index\.json/);
  if (level) return json({ level: level[1], title: level[1].toUpperCase(), lessons: [{ id: `${level[1]}-01` }] });
  // Empty word lists and no audio index: the screens draw without loading the
  // real (large) data, so the suite stays fast and deterministic.
  if (/\/hsk\/\d\.json/.test(u)) return json({ items: [] });
  return json({});
};
// Home and the tone trainer both read through src/data-url.js.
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

test('the Anki tile in Aprender › Practica goes to Más › Anki', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());
  const container = new dom.FakeNode('div');
  const moves = [];
  await learnHub.render(container, { route: { name: 'learn', segments: [] }, navigate: (to) => moves.push(to) });

  const practice = container.querySelectorAll('.menu-group')[1];
  assert.equal(practice.querySelector('.menu-group-title').textContent, 'Practica');
  const anki = byArea(practice, 'anki');
  assert.ok(anki, 'the practice block has the Anki tile');
  assert.equal(anki.querySelectorAll('span')[0].textContent, 'Mazos de Anki');
  anki.click();
  assert.deepEqual(moves, ['extras/anki']);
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

const card = (id, due) => ({
  id,
  hanzi: `字${id}`,
  pinyin: 'zì',
  english: ['char'],
  due,
  interval: 1,
  ease: 2.5,
  reps: 1,
  lapses: 0,
});

test('Review offers the Anki import when the deck is empty or almost, not when it is big', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());

  for (const [label, cards, expected] of [
    ['empty deck', [], true],
    ['almost empty deck', Array.from({ length: 5 }, (_, i) => card(i, Date.now() + 86_400_000)), true],
    ['full deck', Array.from({ length: 60 }, (_, i) => card(i, Date.now() + 86_400_000)), false],
  ]) {
    for (const { key } of await storage.list('srs')) await storage.delete('srs', key);
    for (const entry of cards) await storage.set('srs', entry.id, entry);
    const { render } = await import('../src/screens/review.js');
    const container = new dom.FakeNode('div');
    const moves = [];
    const cleanup = await render(container, { navigate: (to) => moves.push(to) });
    await waitFor(dom, () => (container.querySelector('.review-empty') ? true : null));
    const button = byRole(container, 'review-anki-import');
    assert.equal(Boolean(button), expected, `Review on a ${label}: import shortcut ${expected ? 'shown' : 'hidden'}`);
    if (expected) {
      assert.equal(button.textContent, 'Importar mazo de Anki');
      button.click();
      assert.deepEqual(moves, ['extras/anki'], `Review on a ${label}: the button opens Más › Anki`);
    }
    cleanup?.();
  }
});

test('Home shows the Anki card, its X hides it and the choice is remembered', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());
  configure({ base: new URL('../public/data/', import.meta.url).href, fetch: fetchStub });
  await storage.delete('settings', 'homeAnkiHidden');

  const { render } = await import('../src/screens/home.js');
  const container = new dom.FakeNode('div');
  const moves = [];
  await render(container, { navigate: (to) => moves.push(to) });
  const anki = byRole(container, 'anki');
  assert.ok(anki, 'Home has the Anki reminder card');
  assert.equal(anki.querySelector('h2').textContent, 'Importa tus mazos de Anki');

  byRole(anki, 'anki-go').click();
  assert.deepEqual(moves, ['extras/anki'], 'the card opens Más › Anki');

  const hide = byRole(anki, 'anki-hide');
  assert.ok(hide.getAttribute('aria-label'), 'the X has an accessible name');
  hide.click();
  let hidden = false;
  for (let i = 0; i < 100 && !hidden; i += 1) {
    await dom.tick();
    hidden = (await storage.get('settings', 'homeAnkiHidden')) === true;
  }
  assert.ok(hidden, 'the X is remembered');

  const again = new dom.FakeNode('div');
  await render(again, { navigate() {} });
  assert.equal(byRole(again, 'anki'), undefined, 'the card stays hidden on the next visit');

  await storage.delete('settings', 'homeAnkiHidden');
});

test('the new texts exist in en and es', () => {
  assert.equal(ES.toneTrainer.seePairs, 'Ver los 20 pares de tonos');
  assert.equal(EN.toneTrainer.seePairs, 'See the 20 tone pairs');
  assert.equal(ES.hubs.learn.anki, 'Mazos de Anki');
  assert.equal(EN.hubs.learn.anki, 'Anki decks');
  assert.equal(ES.review.ankiImport, 'Importar mazo de Anki');
  assert.equal(EN.home.anki.action, 'Import an Anki deck');
});
