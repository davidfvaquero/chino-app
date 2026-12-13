import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClassList } from '../src/extras/class-list-parse.js';

// Invented, trivial vocabulary only (no textbook lists).
const row = (over) => ({
  line: 1, raw: '', ok: false, hanzi: '', pinyin: '', meaning: '', filled: false, error: null, duplicate: false,
  ...over,
});

test('parses | separated lines with numbered pinyin', () => {
  const { rows, counts } = parseClassList('你好 | ni3 hao3 | hola');
  assert.deepEqual(rows, [row({
    raw: '你好 | ni3 hao3 | hola',
    ok: true, hanzi: '你好', pinyin: 'nǐ hǎo', meaning: 'hola',
  })]);
  assert.deepEqual(counts, { ok: 1, error: 0, duplicate: 0 });
});

test('accepts tab and semicolon separators', () => {
  const { rows } = parseClassList('谢谢\tshi4 shi5\tgracias\n再见;zai4 jian4;adios');
  assert.deepEqual(rows.map((r) => [r.line, r.hanzi, r.pinyin, r.meaning, r.ok]), [
    [1, '谢谢', 'shì shi', 'gracias', true],
    [2, '再见', 'zài jiàn', 'adios', true],
  ]);
});

test('a pipe wins over tabs and semicolons in the same line', () => {
  const { rows } = parseClassList('水 | shui3 | agua; bebida');
  assert.equal(rows[0].ok, true);
  assert.equal(rows[0].pinyin, 'shuǐ');
  assert.equal(rows[0].meaning, 'agua; bebida');
});

test('numbered and tone-marked input normalise to the same reading', () => {
  const numbered = parseClassList('你好 | ni3 hao3');
  const marked = parseClassList('你好 | NǏ HǍO');
  assert.equal(numbered.rows[0].pinyin, 'nǐ hǎo');
  assert.equal(marked.rows[0].pinyin, 'nǐ hǎo');
  assert.equal(numbered.rows[0].pinyin, marked.rows[0].pinyin);
});

test('normalises v / u: to ü and drops neutral tone numbers', () => {
  const { rows } = parseClassList('女 | nu:3 | mujer\n绿 | lv4 | verde\n好 | hao5 | bueno');
  assert.deepEqual(rows.map((r) => r.pinyin), ['nǚ', 'lǜ', 'hao']);
});

test('accepts a single-token numbered reading ("nihao3")', () => {
  const { rows } = parseClassList('你好 | nihao3');
  assert.equal(rows[0].pinyin, 'nihǎo');
  assert.equal(rows[0].ok, true);
});

test('meaning is optional (two fields is a valid row)', () => {
  const { rows } = parseClassList('猫 | mao1');
  assert.deepEqual(rows.map((r) => [r.ok, r.meaning, r.filled]), [[true, '', false]]);
});

test('reports field-count errors', () => {
  const { rows, counts } = parseClassList('你好\n你好 | ni3 | hola | extra');
  assert.deepEqual(rows.map((r) => r.error), ['class.err.fields', 'class.err.fields']);
  assert.deepEqual(counts, { ok: 0, error: 2, duplicate: 0 });
});

test('reports a hanzi error when the field has no CJK character', () => {
  const { rows } = parseClassList('hola | ni3 hao3 | saludo');
  assert.equal(rows[0].error, 'class.err.hanzi');
  assert.equal(rows[0].ok, false);
});

test('reports a pinyin error for invalid readings', () => {
  const text = ['你好 | hola', '你好 | ni3hao3', '你好 | nǐ3', '你好 | nii', '你好 | ', '你好 | 3'].join('\n');
  const { rows, counts } = parseClassList(text);
  assert.deepEqual(rows.map((r) => r.error), Array(6).fill('class.err.pinyin'));
  assert.deepEqual(counts, { ok: 0, error: 6, duplicate: 0 });
});

test('blank lines and # comments are ignored but keep line numbers', () => {
  const text = '# mi lista\n\n你好 | ni3 hao3 | hola\n   \n# otra\n谢谢 | xie4 xie5 | gracias';
  const { rows, counts } = parseClassList(text);
  assert.deepEqual(rows.map((r) => r.line), [3, 6]);
  assert.deepEqual(rows.map((r) => r.hanzi), ['你好', '谢谢']);
  assert.deepEqual(counts, { ok: 2, error: 0, duplicate: 0 });
});

test('repeated hanzi + reading is a duplicate, not a format error', () => {
  const text = '你好 | ni3 hao3 | hola\n你好 | nǐ hǎo | hola otra vez\n你好 | ni3 hao3';
  const { rows, counts } = parseClassList(text);
  assert.deepEqual(rows.map((r) => [r.ok, r.duplicate, r.error]), [
    [true, false, null],
    [false, true, 'class.err.dup'],
    [false, true, 'class.err.dup'],
  ]);
  assert.deepEqual(counts, { ok: 1, error: 0, duplicate: 2 });
});

test('same hanzi with a different reading is not a duplicate', () => {
  const { rows, counts } = parseClassList('好 | hao3 | bueno\n好 | hao4 | gustar');
  assert.deepEqual(rows.map((r) => [r.ok, r.duplicate]), [[true, false], [true, false]]);
  assert.deepEqual(counts, { ok: 2, error: 0, duplicate: 0 });
});

test('handles full-width ｜ and ideographic space', () => {
  const { rows } = parseClassList('你好　｜　ni3　hao3　｜　hola');
  assert.deepEqual(rows.map((r) => [r.ok, r.hanzi, r.pinyin, r.meaning]), [
    [true, '你好', 'nǐ hǎo', 'hola'],
  ]);
});

test('handles full-width ； as the semicolon separator', () => {
  const { rows } = parseClassList('水；shui3；agua');
  assert.deepEqual(rows.map((r) => [r.ok, r.pinyin, r.meaning]), [[true, 'shuǐ', 'agua']]);
});

test('lookup fills a missing meaning and marks the row filled', () => {
  const lookup = (hanzi) => (hanzi === '你好' ? { pinyin: 'nǐ hǎo', meaning: 'hola' } : null);
  const { rows } = parseClassList('你好 | ni3 hao3\n猫 | mao1 | gato\n狗 | gou3', { lookup });
  assert.deepEqual(rows.map((r) => [r.meaning, r.filled, r.ok]), [
    ['hola', true, true],
    ['gato', false, true],
    ['', false, true],
  ]);
});

test('lookup is never consulted when the user supplied a meaning', () => {
  let calls = 0;
  const lookup = () => { calls++; return { meaning: 'desde el diccionario' }; };
  const { rows } = parseClassList('你好 | ni3 hao3 | saludo', { lookup });
  assert.equal(rows[0].meaning, 'saludo');
  assert.equal(rows[0].filled, false);
  assert.equal(calls, 0);
});

test('lookup returning null leaves the meaning empty', () => {
  const { rows } = parseClassList('你好 | ni3 hao3', { lookup: () => null });
  assert.deepEqual([rows[0].meaning, rows[0].filled, rows[0].ok], ['', false, true]);
});

test('counts always add up to the number of rows', () => {
  const text = [
    '# cabecera',
    '你好 | ni3 hao3 | hola',
    '你好 | nǐ hǎo | repetido',
    'hola | ni3 | saludo',
    '水 | shui3 | agua',
    'fila-sin-separador',
    '',
    '好 | hao5 | bueno',
  ].join('\n');
  const { rows, counts } = parseClassList(text);
  assert.equal(rows.length, 6);
  assert.equal(counts.ok + counts.error + counts.duplicate, rows.length);
  assert.deepEqual(counts, { ok: 3, error: 2, duplicate: 1 });
});

test('every row has the full contract shape and null error when ok', () => {
  const { rows } = parseClassList('你好 | ni3 hao3 | hola');
  assert.deepEqual(Object.keys(rows[0]).sort(), [
    'duplicate', 'error', 'filled', 'hanzi', 'line', 'meaning', 'ok', 'pinyin', 'raw',
  ]);
  assert.equal(rows[0].error, null);
});

test('empty or missing text yields no rows', () => {
  assert.deepEqual(parseClassList(''), { rows: [], counts: { ok: 0, error: 0, duplicate: 0 } });
  assert.deepEqual(parseClassList(undefined), { rows: [], counts: { ok: 0, error: 0, duplicate: 0 } });
  assert.deepEqual(parseClassList('\n\n# solo comentarios\n'), { rows: [], counts: { ok: 0, error: 0, duplicate: 0 } });
});

test('handles CRLF line endings', () => {
  const { rows } = parseClassList('你好 | ni3 hao3 | hola\r\n谢谢 | xie4 xie5 | gracias\r\n');
  assert.deepEqual(rows.map((r) => [r.line, r.hanzi]), [[1, '你好'], [2, '谢谢']]);
});
