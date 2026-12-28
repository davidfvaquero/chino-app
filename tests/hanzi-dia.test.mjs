import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectHanzi, validateStroke, modeFeedback, screenData, resolveLevel, writingStreak } from '../src/learn/hanzi-dia-logic.js';
import { localDayNumber } from '../src/day.js';
import { toStrokeSet } from '../src/learn/strokes-data.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const index = read('../public/data/strokes/index.json');

test('la elección local es determinista y no repite durante 30 días en cada nivel', () => {
  for (let level = 1; level <= 6; level++) {
    const words = read(`../public/data/hsk/${level}.json`).items;
    const seen = new Set();
    for (let day = 0; day < 30; day++) {
      const date = new Date(2026, 11, 15 + day, 12);
      const options = { date, level, words, strokeIndex: index };
      const result = selectHanzi(options);
      assert.deepEqual(result, selectHanzi(options));
      assert.ok(index.lookup[result.hanzi] !== undefined);
      seen.add(result.hanzi);
    }
    assert.equal(seen.size, 30);
  }
});

test('otro hanzi no repite los elegidos y respeta los siguientes 29 titulares', () => {
  const words = read('../public/data/hsk/1.json').items;
  const date = new Date(2026, 11, 15, 12);
  const opts = { words, strokeIndex: index, date, level: 1 };
  const first = selectHanzi(opts);
  const other = selectHanzi({ ...opts, alternate: true, history: [{day: localDayNumber(date), hanzi: first.hanzi}] });
  assert.notEqual(other.hanzi, first.hanzi);
  const history = [{day: localDayNumber(date), hanzi: other.hanzi}];
  for (let offset = 1; offset <= 29; offset++) {
    const next = new Date(2026, 11, 15 + offset, 12);
    assert.notEqual(selectHanzi({ ...opts, date: next, history }).hanzi, other.hanzi);
  }
});

test('rechaza candidatos insuficientes y usa el ajuste HSK', () => {
  assert.equal(selectHanzi({ words: [], strokeIndex: index }), null);
  assert.equal(resolveLevel('hsk3'), 3);
  assert.equal(resolveLevel('error'), 1);
});

test('acepta trazos ruidosos, rechaza forma incorrecta, inversa y orden erróneo', () => {
  const median = [[100, 100], [400, 100], [700, 500]];
  const good = [[110, 110], [390, 115], [690, 510]];
  assert.deepEqual(validateStroke(good, median), {ok: true, reason: null});
  assert.deepEqual(validateStroke([...good].reverse(), median), {ok: false, reason: 'reversed'});
  assert.deepEqual(validateStroke([[100,100],[100,700],[700,500]], median), {ok: false, reason: 'shape'});
  assert.deepEqual(validateStroke(good, median, {expectedIndex: 1, strokeIndex: 2}), {ok: false, reason: 'order'});
  assert.equal(validateStroke(good.map(([x,y]) => [x/2,y/2]), median, {width:512,height:512}).ok, true);
  assert.equal(validateStroke([], median).reason, 'invalid');
});

test('valida una mediana real transformada por strokes-data', () => {
  const id = index.lookup['你'];
  const shard = read(`../public/data/strokes/${index.shardFiles[id]}`);
  const raw = Array.isArray(shard) ? shard.find((item) => item.character === '你') : shard['你'];
  const median = toStrokeSet(raw).medians[0];
  const noisy = median.map(([x, y], i) => [x + (i % 2 ? 18 : -18), y + 12]);
  assert.equal(validateStroke(noisy, median).ok, true);
  assert.equal(validateStroke([...noisy].reverse(), median).reason, 'reversed');
});

test('pistas y puntuación por modo', () => {
  assert.equal(modeFeedback('guided').showHint, true);
  assert.equal(modeFeedback('hint', {failures:1, elapsedMs:4999}).showHint, false);
  assert.equal(modeFeedback('hint', {failures:2}).showHint, true);
  assert.equal(modeFeedback('hint', {elapsedMs:5000}).showHint, true);
  assert.deepEqual(modeFeedback('solo', {totalStrokes:4, errors:1}), {showHint:false, score:75});
});

test('datos de pantalla y racha específica de escritura', () => {
  const entry = {hanzi:'爱', pinyin:'ài'};
  const data = screenData(entry, {defsEs:['amar']}, [{hanzi:'爱情'}, {simp:'爱人',pinyinTone:'àirén'}]);
  assert.equal(data.examples[1].hanzi, '爱人');
  assert.equal(data.examples[1].pinyin, 'àirén');
  assert.equal(data.meaningEs, 'amar');
  assert.equal(data.audio, '爱');
  assert.equal(data.examples.length, 2);
  let state = writingStreak({}, new Date(2026,0,1));
  assert.equal(writingStreak(state, new Date(2026,0,1)).streak, 1);
  state = writingStreak(state, new Date(2026,0,2));
  assert.equal(state.streak, 2);
  state = writingStreak(state, new Date(2026,0,4));
  assert.equal(state.streak, 1);
  assert.equal(state.bestStreak, 2);
});
