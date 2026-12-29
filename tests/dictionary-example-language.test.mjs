// tests/dictionary-example-language.test.mjs
//
// The Spanish-UI rule for dictionary examples (REVIEW-app-chino §5, luna's
// step-11 finding): an example whose `es` is missing (or is just the English
// original) must be shown marked «en inglés», and the row must NOT offer
// «Guardar frase» — a card saved there would store English as its Spanish
// side. Same rule in src/phrase.js for any line without a translation.
//
// Renders the real exported builders in a fake DOM: no browser needed.
//
// Run with `node --test tests/dictionary-example-language.test.mjs` or `npm test`.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { installFakeDom, byText } from './helpers/fake-dom.mjs';

const dom = installFakeDom();

const { registerLocale, setLocale } = await import('../src/i18n.js');
const { exampleItem } = await import('../src/screens/dictionary.js');
const { phraseSaveControl, hasSpanishTranslation } = await import('../src/phrase.js');

// Only the keys these builders read; the shards themselves are covered by the
// i18n tests.
registerLocale('es', {
  phrase: { save: 'Guardar frase', saveFor: 'Guardar frase: {hanzi}', englishOnly: 'en inglés' },
  dict: { audio: 'Reproducir', exampleAudioFor: 'Reproducir el ejemplo: {zh}', added: 'Añadida ✓' },
});
setLocale('es');

const englishOnlyExample = {
  id: 392248,
  zh: '你好，怎么样？',
  pinyin: 'Nǐ hǎo zěn me yàng',
  en: 'Good day, how are you?',
};

const spanishExample = { ...englishOnlyExample, id: 545888, es: 'Buenas noches, ¿cómo estás?' };

const saveButtons = (node) =>
  node.descendants().filter((el) => el.tagName === 'button' && el.textContent.trim() === 'Guardar frase');

test('hasSpanishTranslation: present and different from the English original', () => {
  assert.equal(hasSpanishTranslation(spanishExample), true);
  assert.equal(hasSpanishTranslation(englishOnlyExample), false, 'no es field');
  assert.equal(hasSpanishTranslation({ es: '   ' }), false, 'blank es');
  assert.equal(hasSpanishTranslation({ es: 'Hello', en: 'Hello' }), false, 'es is just en');
  assert.equal(hasSpanishTranslation({ es: 'Hola' }), true, 'no en to compare: es wins');
  assert.equal(hasSpanishTranslation(null), false);
});

test('an English-only example is marked «en inglés» and offers no «Guardar frase»', () => {
  const row = exampleItem(englishOnlyExample, '你好');

  assert.equal(row.getAttribute('data-spanish'), 'false');
  assert.ok(byText(row, 'en inglés'), 'the row says the translation is in English');
  assert.equal(saveButtons(row).length, 0, 'no save button for an untranslated example');
  assert.ok(
    row.descendants().some((el) => el.tagName === 'p' && el.getAttribute('lang') === 'en'),
    'the English text is marked lang="en" for screen readers',
  );
});

test('a translated example shows Spanish and keeps «Guardar frase»', () => {
  const row = exampleItem(spanishExample, '你好');

  assert.equal(row.getAttribute('data-spanish'), 'true');
  assert.equal(byText(row, 'en inglés'), undefined);
  assert.equal(saveButtons(row).length, 1);
  assert.match(row.textContent, /Buenas noches, ¿cómo estás\?/);
});

test('phraseSaveControl refuses a line with no translation in Spanish', () => {
  const control = phraseSaveControl({ hanzi: '你好，怎么样？', pinyin: 'Nǐ hǎo zěn me yàng', translation: [] });

  assert.equal(saveButtons(control).length, 0);
  assert.match(control.textContent, /en inglés/);
});

test('phraseSaveControl keeps the button when the line has a translation', () => {
  const control = phraseSaveControl({
    hanzi: '你好，怎么样？',
    pinyin: 'Nǐ hǎo zěn me yàng',
    translation: ['Hola, ¿cómo estás?'],
  });

  assert.equal(saveButtons(control).length, 1);
});

after(() => dom.restore());
