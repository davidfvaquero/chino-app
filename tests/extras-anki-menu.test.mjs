/**
 * extras-anki-menu.test.mjs — «Mazos de Anki» must be visible in Más without
 * opening anything (David, 29-12: «en Mas no aparece nada de Anki»).
 *
 * It used to be the fifth tile of «Herramientas», and blocks with more than
 * four tiles fold behind <details>, so the card was hidden until you opened
 * the disclosure. Now Anki is its own block, above Herramientas, always open.
 *
 * Behaviour, not source text: renders the real hub with the tiny fake DOM.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import * as extrasHub from '../src/screens/extras.js';

const LOCALES = new URL('../src/locales/', import.meta.url);
const EN = await loadMergedLocale(LOCALES, 'en');
const ES = await loadMergedLocale(LOCALES, 'es');
registerLocale('en', EN);
registerLocale('es', ES);

const TITLE = { es: 'Mazos de Anki', en: 'Anki decks' };

for (const [code, title] of Object.entries(TITLE)) {
  test(`Más shows «${title}» without opening a disclosure (${code}) and opens Anki`, async (t) => {
    setLocale(code);
    const dom = installFakeDom();
    t.after(() => dom.restore());

    const container = new dom.FakeNode('div');
    const moves = [];
    await extrasHub.render(container, { route: { name: 'extras', segments: [] }, navigate: (to) => moves.push(to) });

    const card = container.querySelectorAll('.card.field').find((node) => node.dataset.area === 'anki');
    assert.ok(card, `${code}: Más has no Anki card`);
    assert.equal(card.querySelectorAll('span')[0].textContent, title, `${code}: the Anki card title`);
    // Visible on load: no <details> above the card, open or not.
    assert.equal(card.closest('details'), null, `${code}: the Anki card sits outside every foldable block`);

    const block = card.closest('.menu-group');
    assert.equal(block.querySelector('.menu-group-title').textContent, 'Anki', `${code}: its block is titled Anki`);
    const blocks = container.querySelectorAll('.menu-group');
    assert.ok(
      blocks.indexOf(block) < blocks.findIndex((node) => node.querySelector('.menu-group-title')?.textContent === (code === 'es' ? 'Herramientas' : 'Tools')),
      `${code}: the Anki block comes above Tools`,
    );

    card.click();
    assert.deepEqual(moves, ['extras/anki'], `${code}: the card opens Más › Anki`);
  });
}

test('herramientas keeps four tiles, so nothing in Más is folded by default', () => {
  const tools = extrasHub.MENU.groups.find((group) => group.key === 'tools');
  assert.ok(tools.areas.length <= 4, `tools has ${tools.areas.length} tiles`);
  assert.ok(!tools.areas.includes('anki'), 'anki left the tools block');
  assert.deepEqual(
    extrasHub.MENU.groups.flatMap((group) => group.areas).sort(),
    extrasHub.MENU.areas.filter((area) => !(area in extrasHub.REDIRECTS)).sort(),
    'every route in AREAS is painted exactly once (retired routes excluded)',
  );
});
