import test from 'node:test';
import assert from 'node:assert/strict';
import { appendHistory, levelRows } from '../src/learn/placement.js';

test('placement breakdown hides levels with no questions', () => {
  const rows = levelRows({ 1: { correct: 0, total: 0, skipped: 0 }, 2: { correct: 3, total: 5, skipped: 1 } });
  assert.deepEqual(rows, [['2', { correct: 3, total: 5, skipped: 1 }]]);
});

test('placement history preserves previous results in order', () => {
  const previous = [{ date: '2026-01-01', level: 2 }];
  assert.deepEqual(appendHistory(previous, { date: '2026-06-03', level: 3 }), [
    { date: '2026-01-01', level: 2 }, { date: '2026-06-03', level: 3 },
  ]);
  assert.equal(previous.length, 1);
});

/* ---------------------------- hallazgo 10: historial roto -------------- */

import { readFileSync } from 'node:fs';
import { registerLocale } from '../src/i18n.js';
import storage from '../src/storage.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { render } from '../src/learn/placement.js';
import { normalizeHistory } from '../src/learn/placement-gen.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
registerLocale('en', readJson('src/locales/en.d/placement.json'));

test('normalizeHistory se queda solo con fechas válidas y niveles 0-6', () => {
  const rows = normalizeHistory([
    { date: 'x', level: 'a' },
    { date: '2026-12-01T00:00:00Z', level: 2 },
    { date: '2026-12-02T00:00:00Z', level: 9 },
    { date: '2026-12-03T00:00:00Z', level: '3' },
    { level: 1 },
    null,
  ]);
  assert.deepEqual(rows, [
    { date: '2026-12-01T00:00:00.000Z', level: 2 },
    { date: '2026-12-03T00:00:00.000Z', level: 3 },
  ]);
  assert.deepEqual(normalizeHistory('no es un array'), []);
  assert.deepEqual(normalizeHistory(undefined), []);
});

test('una fila rota del historial no deja la pantalla en blanco (hallazgo 10)', async () => {
  const dom = installFakeDom();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (/\/data\/(es\/)?hsk\/[1-6]\.json$/.test(path)) return { ok: true, json: async () => ({ items: [] }) };
    if (path.endsWith('/data/sentences/index.json') || /\/data\/(es\/)?sentences\/index\.json$/.test(path)) return { ok: true, json: async () => ({ shards: [] }) };
    if (/\/data\/(es\/)?lessons\/hsk[1-4]\/index\.json$/.test(path)) return { ok: true, json: async () => ({ lessons: [] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    await storage.set('progress', 'placement:history', [
      { date: 'x', level: 'a' },
      { date: '2026-12-01T00:00:00Z', level: 2 },
    ]);
    const container = document.createElement('div');
    await render(container, { navigate() {} });
    const text = container.textContent;
    assert.match(text, /Dec 1, 2026/, 'la fila buena se ve');
    assert.doesNotMatch(text, /Your progress:[\s\S]*→/, 'solo hay una fila');
    assert.doesNotMatch(text, /Invalid/, 'no revienta con la fecha rota');
    assert.equal(container.placementApi.state().phase, 'setup');
  } finally {
    globalThis.fetch = originalFetch;
    dom.restore();
  }
});
