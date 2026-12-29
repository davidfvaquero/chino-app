/**
 * «Descomponer una palabra» (sustituye a palabra/hanzi del día):
 *  - lógica pura de la cadena -> palabras y hanzis (1, 2, 3, 4 hanzis, frase,
 *    mezcla, hanzi sin datos de trazos, entrada vacía),
 *  - contenido chino contrastado: 20 palabras HSK 1-4 con su pinyin, su
 *    significado en español y su radical (datos reales de public/data),
 *  - comportamiento de la pantalla con el DOM falso: consulta hanzi, pinyin sin
 *    tonos y español, elección entre coincidencias, «Añadir al repaso»
 *    idempotente y la ruta antigua `#/learn/hanzi-del-dia` que redirige.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import {
  splitQuery, charsOf, isHanziChar, charCard, wordCard, glossOf, glossIsEnglish, glossIsReference, joinWritten,
} from '../src/learn/palabra-logic.js';
import { configure as configureDictionary, lookup } from '../src/dictionary.js';
import { loadStrokes } from '../src/learn/strokes-data.js';
import { getDecomposition, loadRadicalIndex } from '../src/learn/radicals.js';
import { registerLocale, setLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { listCards } from '../src/srs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');

/* ------------------------------------------------------------------ setup -- */

/** Sirve public/data como si fuese la red (dictionary, strokes y radicals). */
async function fileFetch(url) {
  const text0 = String(url);
  const filePath = text0.startsWith('file://') ? fileURLToPath(text0) : text0;
  const at = filePath.indexOf('/data/');
  const rel = at >= 0 ? filePath.slice(at + 6) : filePath.replace(/^\/?data\//, '');
  const body = await fs.promises.readFile(path.join(DATA, rel), 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(body) };
}

before(() => {
  globalThis.fetch = fileFetch;
  configureDictionary({ fetch: fileFetch });
});

/* ------------------------------------------------------------------- pure -- */

test('splitQuery: entrada vacía no produce unidades', () => {
  for (const value of ['', '   ', null, undefined]) {
    assert.deepEqual(splitQuery(value), { text: '', kind: 'empty', units: [] });
  }
});

test('splitQuery: palabra de 1, 2, 3 y 4 hanzis', () => {
  const one = splitQuery('好');
  assert.equal(one.kind, 'hanzi');
  assert.deepEqual(one.units, [{ kind: 'word', text: '好', chars: ['好'] }]);

  const three = splitQuery('图书馆');
  assert.equal(three.kind, 'hanzi');
  assert.deepEqual(three.units[0].chars, ['图', '书', '馆']);

  const four = splitQuery('中华人民共和国');
  assert.equal(four.units.length, 1);
  assert.equal(four.units[0].chars.length, 7);

  const two = splitQuery('你好');
  assert.deepEqual(two.units[0].chars, ['你', '好']);
  assert.equal(charsOf('图书馆').join(''), '图书馆');
});

test('splitQuery: frase, mezcla de hanzi y letras y pinyin suelto', () => {
  const phrase = splitQuery('我 喜欢 书');
  assert.deepEqual(phrase.units.map((unit) => unit.text), ['我', '喜欢', '书']);
  assert.ok(phrase.units.every((unit) => unit.kind === 'word'));

  const mixed = splitQuery('你好 abc 世界');
  assert.deepEqual(mixed.units.map((unit) => unit.kind), ['word', 'text', 'word']);
  assert.deepEqual(mixed.units.map((unit) => unit.text), ['你好', 'abc', '世界']);
  assert.equal(mixed.kind, 'hanzi');

  const latin = splitQuery('tú shū guǎn');
  assert.equal(latin.kind, 'latin');
  assert.deepEqual(latin.units, [{ kind: 'text', text: 'tú shū guǎn' }]);

  const spanish = splitQuery('biblioteca');
  assert.equal(spanish.kind, 'latin');
  assert.equal(spanish.units.length, 1);
  assert.ok(isHanziChar('你'));
  assert.ok(!isHanziChar('a'));
});

test('charCard: un hanzi sin datos de trazos sigue teniendo ficha', () => {
  const card = charCard({ hanzi: '龘', entry: { pinyinTone: 'dá', defs: ['dragon'], defsEs: [] } });
  assert.equal(card.hanzi, '龘');
  assert.equal(card.pinyin, 'dá');
  assert.equal(card.meaning, 'dragon');
  assert.equal(card.meaningIsEnglish, true);
  assert.equal(card.strokeCount, null, 'sin datos de trazos no se inventa un número');
  assert.equal(card.radical, null);
  assert.deepEqual(card.common, []);
});

test('charCard: radical, trazos y palabras que lo usan (máximo 3)', () => {
  const card = charCard({
    hanzi: '馆',
    entry: { pinyinTone: 'guǎn', defs: ['building'], defsEs: ['edificio'] },
    strokes: 11,
    decomposition: { parts: ['饣', '官', '？'], radical: '饣', kangxiNumber: 184 },
    radicalInfo: { symbol: '食', pinyin: 'shí' },
    common: [
      { hanzi: '图书馆', pinyin: 'tú shū guǎn', meaning: 'biblioteca' },
      { hanzi: '饭馆', pinyin: 'fàn guǎn', meaning: 'restaurante' },
      { hanzi: '大使馆', pinyin: 'dà shǐ guǎn', meaning: 'embajada' },
      { hanzi: '宾馆', pinyin: 'bīn guǎn', meaning: 'hotel' },
      { hanzi: '馆', pinyin: 'guǎn', meaning: 'edificio' },
    ],
  });
  assert.equal(card.meaning, 'edificio');
  assert.equal(card.meaningIsEnglish, false);
  assert.equal(card.strokeCount, 11);
  assert.deepEqual(card.radical, { symbol: '饣', pinyin: 'shí' }, 'el símbolo es el del carácter, la lectura la del Kangxi');
  assert.deepEqual(card.parts, ['饣', '官'], 'los componentes desconocidos (？) no se muestran');
  assert.deepEqual(card.common.map((word) => word.hanzi), ['图书馆', '饭馆', '大使馆']);
});

test('wordCard: pinyin y significado del diccionario, o de las partes si falta', () => {
  const view = wordCard({
    word: '图书馆',
    entry: { pinyinTone: 'tú shū guǎn', defs: ['library'], defsEs: ['biblioteca'] },
    chars: [charCard({ hanzi: '图', entry: { pinyinTone: 'tú' } })],
  });
  assert.equal(view.pinyin, 'tú shū guǎn');
  assert.equal(view.meaning, 'biblioteca');
  assert.equal(view.known, true);

  const partial = wordCard({ word: '某词', entry: null, chars: [charCard({ hanzi: '某', entry: { pinyinTone: 'mǒu' } }), charCard({ hanzi: '词', entry: { pinyinTone: 'cí' } })] });
  assert.equal(partial.pinyin, 'mǒu cí');
  assert.equal(partial.meaning, '');
  assert.equal(partial.known, false);

  assert.equal(glossOf({ defs: ['library'], defsEs: ['biblioteca'] }), 'biblioteca');
  assert.equal(glossOf(null), '');
  assert.equal(glossIsEnglish({ defs: ['library'] }), true);
  assert.equal(glossIsEnglish({ defs: ['library'], defsEs: ['biblioteca'] }), false);
  assert.equal(glossIsReference({ defsEs: ['abreviatura de 書經|书经[Shu1 jing1]'] }), true);
  assert.equal(glossIsReference({ defsEs: ['libro', 'carta'] }), false);
  assert.equal(glossIsReference({ defsEs: ['clasificador: 張|张[zhang1]'], defs: ['classifier'] }), true);
  assert.equal(glossOf({ defsEs: ['clasificador: 張|张[zhang1]', 'diagrama'] }), 'diagrama', 'prefiere una definición legible');
  assert.equal(joinWritten(['图', '书', '馆']), '图, 书, 馆');
  assert.equal(joinWritten([]), '');
});

/* -------------------------------------------------- contenido (20 HSK 1-4) -- */

const SAMPLE = [
  { word: '你好', pinyin: 'nǐ hǎo', es: 'hola', radicals: ['亻', '女'] },
  { word: '谢谢', pinyin: 'xiè xie', es: 'agradecer', radicals: ['讠', '讠'] },
  { word: '老师', pinyin: 'lǎo shī', es: 'maestro', radicals: ['老', '巾'] },
  { word: '学生', pinyin: 'xué sheng', es: 'estudiante', radicals: ['子', '生'] },
  { word: '朋友', pinyin: 'péng you', es: 'amigo', radicals: ['月', '又'] },
  { word: '医院', pinyin: 'yī yuàn', es: 'hospital', radicals: ['匸', '阝'] },
  { word: '时间', pinyin: 'shí jiān', es: 'tiempo', radicals: ['日', '门'] },
  { word: '电脑', pinyin: 'diàn nǎo', es: 'computadora', radicals: ['田', '⺼'] },
  { word: '飞机', pinyin: 'fēi jī', es: 'avión', radicals: ['飞', '木'] },
  { word: '西瓜', pinyin: 'xī guā', es: 'sandía', radicals: ['西', '瓜'] },
  { word: '图书馆', pinyin: 'tú shū guǎn', es: 'biblioteca', radicals: ['囗', '乙', '饣'] },
  { word: '中文', pinyin: 'Zhōng wén', es: 'chino', radicals: ['丨', '文'] },
  { word: '手机', pinyin: 'shǒu jī', es: 'teléfono', radicals: ['手', '木'] },
  { word: '北京', pinyin: 'Běi jīng', es: 'Pekín', radicals: ['匕', '亠'] },
  { word: '学习', pinyin: 'xué xí', es: 'aprender', radicals: ['子', '乙'] },
  { word: '工作', pinyin: 'gōng zuò', es: 'trabajar', radicals: ['工', '亻'] },
  { word: '天气', pinyin: 'tiān qì', es: 'tiempo', radicals: ['大', '气'] },
  { word: '喜欢', pinyin: 'xǐ huan', es: 'gustar', radicals: ['口', '欠'] },
  { word: '生日', pinyin: 'shēng rì', es: 'cumpleaños', radicals: ['生', '日'] },
  { word: '新闻', pinyin: 'xīn wén', es: 'noticias', radicals: ['斤', '门'] },
];

test('muestra de 20 palabras HSK 1-4: pinyin, significado en español y radical correctos', async () => {
  const index = new Map((await loadRadicalIndex()).map((radical) => [Number(radical.number), radical]));
  const bySymbol = new Map((await loadRadicalIndex()).map((radical) => [radical.symbol, radical]));
  for (const sample of SAMPLE) {
    const entry = await lookup(sample.word, { spanish: true });
    assert.ok(entry, `${sample.word} no está en el diccionario`);
    assert.equal(entry.pinyinTone, sample.pinyin, `pinyin de ${sample.word}`);
    assert.ok((entry.defsEs ?? []).length, `${sample.word} sin traducción al español`);
    assert.match(entry.defsEs.join(' '), new RegExp(sample.es, 'i'), `significado de ${sample.word}`);
    const chars = charsOf(sample.word);
    assert.equal(chars.length, sample.radicals.length);
    for (const [i, char] of chars.entries()) {
      const set = await loadStrokes(char);
      assert.ok(set?.strokes?.length > 0, `${char} sin datos de trazos`);
      const decomposition = await getDecomposition(char);
      assert.equal(decomposition?.radical, sample.radicals[i], `radical de ${char}`);
      const info = (decomposition.kangxiNumber ? index.get(Number(decomposition.kangxiNumber)) : null)
        ?? bySymbol.get(decomposition.radical);
      // El símbolo de la descomposición puede ser una variante (亻) sin número
      // Kangxi: la pantalla muestra entonces el radical sin lectura.
      if (decomposition.kangxiNumber) assert.ok(info?.pinyin, `${char}: el radical ${decomposition.radical} no tiene lectura`);
    }
  }
});

/* ------------------------------------------------------------- pantalla ---- */

async function mount(ctx = {}) {
  const dom = installFakeDom();
  registerLocale('es', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'es'));
  registerLocale('en', await loadMergedLocale(new URL('../src/locales/', import.meta.url), 'en'));
  setLocale('es');
  const { render } = await import('../src/learn/palabra.js');
  const container = new dom.FakeNode('div');
  await render(container, { route: { params: {} }, navigate() {}, ...ctx });
  return { dom, container };
}

const hanziOf = (root) => root.querySelectorAll('.palabra-word').map((node) => node.dataset.hanzi);

test('la pantalla descompone 图书馆 en tres hanzis con radical, trazos y escritura', async () => {
  const { dom, container } = await mount({ route: { params: { q: '图书馆' } } });
  try {
    assert.equal(container.querySelector('.palabra-results').dataset.state, 'results');
    assert.deepEqual(hanziOf(container), ['图书馆'], 'una palabra');

    const chars = container.querySelectorAll('.palabra-char').map((node) => node.dataset.hanzi);
    assert.deepEqual(chars, ['图', '书', '馆'], 'una tarjeta por hanzi, en orden');

    const count = container.querySelector('.palabra-count').textContent;
    assert.match(count, /3 hanzis/);

    // El pinyin va en spans de color (HTML): el pinyin en claro queda en el
    // atributo, que es lo que el DOM falso conserva.
    const wordNode = container.querySelector('.palabra-word');
    assert.equal(wordNode.querySelector('.pinyin').getAttribute('data-pinyin'), 'tú shū guǎn');
    const text = container.textContent;
    assert.match(text, /biblioteca/, 'significado en español');
    assert.match(text, /Radical 囗/, 'radical del primer hanzi');
    assert.match(text, /Radical 乙/, '书 es del radical 乙 (hallazgo de luna)');
    assert.match(text, /8 trazos/, 'trazos del primer hanzi');
    const pinyins = container.querySelectorAll('.palabra-char').map((node) => node.querySelector('.pinyin').getAttribute('data-pinyin'));
    assert.deepEqual(pinyins, ['tú', 'shū', 'guǎn'], 'pinyin de cada hanzi');
    // Cada hanzi con su propio significado, no la remisión del diccionario.
    assert.match(text, /libro/, '书 se explica como «libro»');
    assert.doesNotMatch(text, /abreviatura de|variante de/, 'sin remisiones crudas de CC-CEDICT');

    // Escritura a mano: uno a uno (arriba) y por cada hanzi.
    assert.equal(container.querySelectorAll('.palabra-write-all').length, 1);
    assert.equal(container.querySelectorAll('.palabra-write-one').length, 3);
    assert.ok(container.querySelector('.palabra-audio'), 'botón de audio');
    assert.ok(container.querySelectorAll('.palabra-add').length >= 4, 'palabra + hanzis al repaso');
  } finally {
    dom.restore();
  }
});

test('acepta pinyin sin tonos y lo convierte en la palabra', async () => {
  const { dom, container } = await mount({ route: { params: { q: 'tushuguan' } } });
  try {
    assert.deepEqual(hanziOf(container), ['图书馆']);
  } finally {
    dom.restore();
  }
});

test('acepta español, lista las coincidencias y abre la elegida', async () => {
  const { dom, container } = await mount({ route: { params: { q: 'biblioteca' } } });
  try {
    const choices = container.querySelectorAll('.palabra-choice');
    assert.ok(choices.length > 1, 'varias coincidencias para elegir');
    assert.match(container.textContent, /Elige una/);
    const first = choices.find((node) => node.dataset.hanzi === '图书馆') ?? choices[0];
    first.dispatch('click');
    await dom.tick();
    await dom.tick();
    assert.deepEqual(hanziOf(container), [first.dataset.hanzi], 'elegir pinta la palabra');
    assert.ok(container.querySelectorAll('.palabra-char').length >= 1);
  } finally {
    dom.restore();
  }
});

test('sin consulta pide una palabra; una consulta sin resultados lo dice', async () => {
  const idle = await mount();
  try {
    assert.equal(idle.container.querySelector('.palabra-results').dataset.state, 'empty');
    assert.match(idle.container.textContent, /Escribe una palabra para empezar/);
  } finally {
    idle.dom.restore();
  }

  const miss = await mount({ route: { params: { q: 'qwxzj' } } });
  try {
    assert.match(miss.container.textContent, /No he encontrado/);
  } finally {
    miss.dom.restore();
  }
});

test('«Añadir al repaso» es idempotente (la misma palabra no entra dos veces)', async () => {
  const { dom, container } = await mount({ route: { params: { q: '你好' } } });
  try {
    const before = (await listCards()).length;
    const add = container.querySelectorAll('.palabra-add')[0];
    add.dispatch('click');
    await dom.tick();
    add.dispatch('click');
    await dom.tick();
    const cards = await listCards();
    assert.equal(cards.length, before + 1, 'una tarjeta nueva, no dos');
    assert.ok(cards.some((card) => card.hanzi === '你好'));
  } finally {
    dom.restore();
  }
});

test('la ruta antigua #/learn/hanzi-del-dia redirige a la pantalla nueva', async () => {
  const dom = installFakeDom();
  try {
    const learn = await import('../src/screens/learn.js');
    const navigations = [];
    const container = new dom.FakeNode('div');
    await learn.render(container, {
      route: { segments: ['hanzi-del-dia'], params: {} },
      navigate: (target) => navigations.push(target),
    });
    assert.deepEqual(navigations, ['learn/palabra'], 'el hub reenvía la ruta retirada');
  } finally {
    dom.restore();
  }
});
