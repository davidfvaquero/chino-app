/**
 * handwriting.test.mjs — pure logic of src/learn/handwriting-logic.js, the
 * board behind «Descomponer una palabra». The old «Hanzi del día» screen, its
 * storage/network layer and its tests are gone (REVIEW-thermo-pantallas 6).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateStroke, modeFeedback, gradeAttempt } from '../src/learn/handwriting-logic.js';
import { toStrokeSet } from '../src/learn/strokes-data.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const index = read('../public/data/strokes/index.json');

test('acepta trazos ruidosos, rechaza forma incorrecta, inversa y orden erróneo', () => {
  const median = [[100, 100], [400, 100], [700, 500]];
  const good = [[110, 110], [390, 115], [690, 510]];
  assert.deepEqual(validateStroke(good, median), { ok: true, reason: null });
  assert.deepEqual(validateStroke([...good].reverse(), median), { ok: false, reason: 'reversed' });
  assert.deepEqual(validateStroke([[100, 100], [100, 700], [700, 500]], median), { ok: false, reason: 'shape' });
  assert.deepEqual(validateStroke(good, median, { expectedIndex: 1, strokeIndex: 2 }), { ok: false, reason: 'order' });
  assert.equal(validateStroke(good.map(([x, y]) => [x / 2, y / 2]), median, { width: 512, height: 512 }).ok, true);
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
  assert.equal(modeFeedback('hint', { failures: 1, elapsedMs: 4999 }).showHint, false);
  assert.equal(modeFeedback('hint', { failures: 2 }).showHint, true);
  assert.equal(modeFeedback('hint', { elapsedMs: 5000 }).showHint, true);
  assert.deepEqual(modeFeedback('solo', { totalStrokes: 4, errors: 1 }), { showHint: false, score: 75 });
});

test('«Solo» califica el intento entero en orden, con trazos invertidos o que faltan', () => {
  const medians = [[[100, 100], [800, 100]], [[500, 300], [500, 900]]];
  assert.deepEqual(gradeAttempt(medians, medians), { errors: 0, score: 100 });
  assert.deepEqual(gradeAttempt([[...medians[0]].reverse(), medians[1]], medians), { errors: 1, score: 50 });
  assert.deepEqual(gradeAttempt([...medians].reverse(), medians), { errors: 2, score: 0 });
  assert.deepEqual(gradeAttempt(medians.slice(0, 1), medians), { errors: 1, score: 50 });
});
