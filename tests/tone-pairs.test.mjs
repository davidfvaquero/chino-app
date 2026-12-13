import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agruparPorPares, extraerTonos } from '../src/learn/tone-pairs-data.js';

const load = (dir, level) =>
  JSON.parse(readFileSync(new URL(`../public/data/${dir}hsk/${level}.json`, import.meta.url))).items;
const items = [1, 2, 3].flatMap(level => load('', level));
const esItems = [1, 2, 3].flatMap(level => load('es/', level));

test('agrupa las palabras y conserva las veinte parejas', () => {
  const groups = agruparPorPares(items);
  assert.equal(Object.keys(groups).length, 20);
  for (const a of [1, 2, 3, 4]) for (const b of [1, 2, 3, 4, 0]) {
    assert.ok(Array.isArray(groups[`${a}-${b}`]));
    for (const item of groups[`${a}-${b}`]) assert.equal(extraerTonos(item.pinyinNumeric).length, 2);
  }
  // Every grouped word lands under its own tone pair.
  for (const [key, words] of Object.entries(groups)) {
    for (const word of words) assert.equal(extraerTonos(word.pinyinNumeric).join('-'), key, word.hanzi);
  }
  for (const [hanzi, key] of [['谢谢', '4-0'], ['老师', '3-1'], ['中国', '1-2']]) {
    assert.ok(groups[key].some(item => item.hanzi === hanzi), hanzi);
  }
});

test('marca sandhi en ejemplos reales y 你好, ausente de HSK 1-3', () => {
  const groups = agruparPorPares([...items, { hanzi: '你好', pinyinNumeric: 'ni3 hao3' }]);
  const find = (key, hanzi) => groups[key].find(item => item.hanzi === hanzi)?.sandhi;
  // 你好 is not in the HSK 1-3 list, so it is injected above; 可以 is real.
  assert.deepEqual(find('3-3', '你好'), { tipo: '3-3', sonido: 'ni2 hao3' });
  assert.deepEqual(find('3-3', '可以'), { tipo: '3-3', sonido: 'ke2 yi3' });
  // 不 / 一 before tone 4: the HSK list already ships the sandhi spelling
  // (bu2dan4, yi2xia4, yi4qi3), which must still be flagged.
  assert.deepEqual(find('2-4', '不但'), { tipo: 'bu', sonido: 'bu2 dan4' });
  assert.deepEqual(find('2-4', '一下'), { tipo: 'yi', sonido: 'yi2 xia4' });
  assert.deepEqual(find('4-3', '一起'), { tipo: 'yi', sonido: 'yi4 qi3' });
  // ... and from the plain reading bu4 / yi1.
  const extra = agruparPorPares([
    { hanzi: '不对', pinyinNumeric: 'bu4 dui4' },
    { hanzi: '一天', pinyinNumeric: 'yi1 tian1' },
  ]);
  assert.deepEqual(extra['4-4'][0].sandhi, { tipo: 'bu', sonido: 'bu2 dui4' });
  assert.deepEqual(extra['1-1'][0].sandhi, { tipo: 'yi', sonido: 'yi4 tian1' });
});

test('añade la traducción al español cuando se pasa', () => {
  const groups = agruparPorPares(items, esItems);
  assert.equal(groups['4-0'].find(item => item.hanzi === '谢谢').es, 'gracias');
  assert.equal(groups['3-1'].find(item => item.hanzi === '老师').es, 'profesor; maestro');
  // Without the Spanish list the field is simply absent.
  assert.equal(agruparPorPares(items)['4-0'].find(item => item.hanzi === '谢谢').es, undefined);
});

test('extrae tonos solo de dos sílabas claras', () => {
  for (const [input, expected] of [['lü4-se4', [4, 4]], ["nu:3'er2", []], ["nv3'er2", [3, 2]], ['hua1r5', []], ['hua1r2', []], ['huar1 zi5', [1, 0]], ['xie4xie5', [4, 0]], ['ni3 hao3 ma5', []], ['ni3 @hao3', []], ['ni3hao', []], ['ni9hao3', []], [null, []]]) {
    assert.deepEqual(extraerTonos(input), expected, String(input));
  }
});
