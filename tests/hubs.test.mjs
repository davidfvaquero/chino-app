/**
 * hubs.test.mjs — the Learn and More menus: every screen with a direct route
 * gets a card, every card carries a title and a short description in both
 * locales, and the rendered menu really paints one labelled block per group.
 *
 * Behaviour, not source text (docs/REVIEW-app-chino.md I2): the menu structure
 * comes from each hub's exported `MENU`, and the block markup is checked on the
 * hub's own `render()` output with the tiny fake DOM. Renaming AREAS, GROUPS or
 * a constant cannot break this test; changing what the user sees does.
 *
 * Owner: t_677d0794.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';
import * as learnHub from '../src/screens/learn.js';
import * as extrasHub from '../src/screens/extras.js';

const LOCALES = new URL('../src/locales/', import.meta.url);
const HUBS = {
  learn: { menu: learnHub.MENU, screen: learnHub, dir: 'learn' },
  extras: { menu: extrasHub.MENU, screen: extrasHub, dir: 'extras' },
};
/** Areas a past task connected (they used to be reachable by route only). */
const NEW_AREAS = {
  learn: ['plan', 'exam', 'typing'],
  extras: ['worksheet', 'anki', 'account'],
};
const MAX_DESCRIPTION = 80;
/** Tiles per block; `start` and (on Learn) `practice` hold five. */
const MAX_TILES = { learn: { start: 5, practice: 5, other: 4 }, extras: { start: 3, other: 5 } };

const load = (hub, area) => import(`../src/${HUBS[hub].dir}/${area}.js`);
const dig = (dict, dotted) => dotted.split('.').reduce((node, part) => node?.[part], dict);

const EN = await loadMergedLocale(LOCALES, 'en');
const ES = await loadMergedLocale(LOCALES, 'es');
registerLocale('en', EN);
registerLocale('es', ES);
setLocale('es');

test('both hubs list the new areas and each area module honours the screen contract', async () => {
  for (const [hub, { menu }] of Object.entries(HUBS)) {
    for (const area of NEW_AREAS[hub]) assert.ok(menu.areas.includes(area), `${hub}: "${area}" missing from MENU.areas`);
    assert.equal(new Set(menu.areas).size, menu.areas.length, `${hub}: MENU.areas has duplicates`);
    for (const area of menu.areas) {
      const module = await load(hub, area);
      assert.match(module.titleKey ?? '', /^[a-z][\w-]*(\.[\w-]+)+$/, `${hub}/${area}.js exports an i18n titleKey`);
      assert.equal(typeof (module.render ?? module.default?.render), 'function', `${hub}/${area}.js exports render`);
    }
  }
});

test('every destination appears in exactly one block, inside the tile limit', () => {
  for (const [hub, { menu }] of Object.entries(HUBS)) {
    const grouped = menu.groups.flatMap((group) => group.areas);
    assert.equal(new Set(grouped).size, grouped.length, `${hub}: an area is grouped twice`);
    for (const area of grouped) {
      const linked = area in (menu.links ?? {});
      assert.ok(linked || menu.areas.includes(area), `${hub}: "${area}" is in a block but not in MENU.areas or MENU.links`);
    }
    const limits = MAX_TILES[hub];
    for (const group of menu.groups) {
      const limit = limits[group.key] ?? limits.other;
      assert.ok(group.areas.length <= limit, `${hub}: block "${group.key}" has ${group.areas.length} tiles, max ${limit}`);
    }
  }
});

test('the rendered menu paints one labelled block per group, each with a titled card', async (t) => {
  const dom = installFakeDom();
  t.after(() => dom.restore());
  for (const [hub, { menu, screen }] of Object.entries(HUBS)) {
    const container = new dom.FakeNode('div');
    await screen.render(container, { route: { name: hub, segments: [] }, navigate() {} });

    const blocks = container.querySelectorAll('.menu-group');
    assert.equal(blocks.length, menu.groups.length, `${hub}: one .menu-group per block`);

    for (const [index, group] of menu.groups.entries()) {
      const block = blocks[index];
      const title = block.querySelector('.menu-group-title');
      assert.ok(title, `${hub}: block "${group.key}" paints a .menu-group-title`);
      assert.ok(String(title.textContent).trim(), `${hub}: block "${group.key}" has a visible heading`);
      if (block.tagName === 'details') {
        // Long blocks fold behind <details>: the summary names the disclosure.
        assert.equal(title.tagName, 'summary', `${hub}: block "${group.key}" names its disclosure with a summary`);
        assert.equal(block.getAttribute('aria-labelledby'), undefined, `${hub}: a folded block needs no aria-labelledby`);
      } else {
        const id = title.getAttribute('id');
        assert.equal(block.getAttribute('aria-labelledby'), id, `${hub}: block "${group.key}" is labelled by its heading`);
        assert.equal(container.querySelectorAll(`#${id}`).length, 1, `${hub}: heading id "${id}" is unique`);
      }

      const cards = block.querySelectorAll('.card.field');
      assert.deepEqual(
        cards.map((card) => card.getAttribute('data-area')),
        group.areas,
        `${hub}: block "${group.key}" paints its areas, in order`,
      );

      for (const card of cards) {
        const area = card.getAttribute('data-area');
        const link = menu.links?.[area];
        const module = link ? null : await load(hub, area);
        const expected = dig(ES, `hubs.${hub}.${area}`) ?? dig(ES, module?.titleKey);
        const painted = card.querySelectorAll('span')[0].textContent;
        assert.equal(painted, expected, `${hub}/${area}: card title comes from the active locale`);
        assert.doesNotMatch(painted, /^[a-z][\w-]*(\.[\w-]+)+$/, `${hub}/${area}: the card shows a raw i18n key`);
      }
    }
  }
});

test('every menu card has a title in en and es (never a raw key)', async () => {
  for (const [code, dict] of [['en', EN], ['es', ES]]) {
    for (const [hub, { menu }] of Object.entries(HUBS)) {
      for (const area of menu.areas) {
        const module = await load(hub, area);
        const label = dig(dict, `hubs.${hub}.${area}`) ?? dig(dict, module.titleKey);
        assert.equal(typeof label, 'string', `${code}: ${hub}/${area} has no title (hubs.${hub}.${area} / ${module.titleKey})`);
        assert.notEqual(label.trim(), '', `${code}: ${hub}/${area} title is empty`);
      }
    }
  }
});

test('every newly connected card has a short description in en and es', () => {
  for (const [code, dict] of [['en', EN], ['es', ES]]) {
    for (const [hub, areas] of Object.entries(NEW_AREAS)) {
      for (const area of areas) {
        const key = `hubs.${hub}.descriptions.${area}`;
        const text = dig(dict, key);
        assert.equal(typeof text, 'string', `${code}: ${key} missing`);
        assert.notEqual(text.trim(), '', `${code}: ${key} is empty`);
        assert.ok(text.length <= MAX_DESCRIPTION, `${code}: ${key} too long (${text.length} > ${MAX_DESCRIPTION})`);
      }
    }
  }
});

test('the es description set matches en one-to-one', () => {
  for (const hub of Object.keys(HUBS)) {
    assert.deepEqual(
      Object.keys(dig(EN, `hubs.${hub}.descriptions`) ?? {}).sort(),
      Object.keys(dig(ES, `hubs.${hub}.descriptions`) ?? {}).sort(),
      `hubs.${hub}.descriptions keys differ between locales`,
    );
  }
});
