import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agruparPorPares, extraerTonos } from '../src/learn/tone-pairs-data.js';

const items = [1, 2, 3].flatMap(level => JSON.parse(readFileSync(new URL(`../public/data/hsk/${level}.json`, import.meta.url))).items);

test('agrupa las palabras y conserva las veinte parejas', () => {
  const groups = agruparPorPares(items);
  assert.equal(Object.keys(groups).length, 20);
  for (const a of [1, 2, 3, 4]) for (const b of [1, 2, 3, 4, 0]) {
    assert.ok(Array.isArray(groups[`${a}-${b}`]));
    for (const item of groups[`${a}-${b}`]) assert.equal(extraerTonos(item.pinyinNumeric).length, 2);
  }
  for (const [hanzi, key] of [['谢谢', '4-0'], ['老师', '3-1'], ['中国', '1-2']]) {
    assert.ok(groups[key].some(item => item.hanzi === hanzi), hanzi);
  }
});

test('marca sandhi en ejemplos reales y 你好, ausente de HSK 1-3', () => {
  const groups = agruparPorPares([...items, { hanzi: '你好', pinyinNumeric: 'ni3 hao3' },
    { hanzi: '不对', pinyinNumeric: 'bu4 dui4' }, { hanzi: '一天', pinyinNumeric: 'yi1 tian1' }]);
  const find = (key, hanzi) => groups[key].find(item => item.hanzi === hanzi)?.sandhi;
  assert.deepEqual(find('3-3', '你好'), { tipo: '3-3', sonido: 'ni2 hao3' });
  assert.deepEqual(find('4-4', '不对'), { tipo: 'bu', sonido: 'bu2 dui4' });
  assert.deepEqual(find('1-1', '一天'), { tipo: 'yi', sonido: 'yi4 tian1' });
  assert.deepEqual(find('2-4', '不但'), { tipo: 'bu', sonido: 'bu2 dan4' });
  assert.deepEqual(find('2-4', '一下'), { tipo: 'yi', sonido: 'yi2 xia4' });
  assert.deepEqual(find('4-3', '一起'), { tipo: 'yi', sonido: 'yi4 qi3' });
});

test('extrae tonos solo de dos sílabas claras', () => {
  for (const [input, expected] of [['lü4-se4', [4, 4]], ["nu:3'er2", []], ["nv3'er2", [3, 2]], ['hua1r5', []], ['hua1r2', []], ['huar1 zi5', [1, 0]], ['xie4xie5', [4, 0]], ['ni3 hao3 ma5', []], ['ni3 @hao3', []], ['ni3hao', []], ['ni9hao3', []], [null, []]]) {
    assert.deepEqual(extraerTonos(input), expected, String(input));
  }
});
