/**
 * consolidation.test.mjs — "fewer repeated screens" (REVIEW-app-chino §2.3–2.5):
 *   - the four statistics screens are one Progress screen with four inner tabs;
 *   - the old statistics / plan / dialogues URLs redirect instead of 404-ing
 *     or reopening a duplicate screen;
 *   - Leer lists readings and dialogues behind one "Lecturas | Diálogos" filter.
 * Drives the real render() on the hand-rolled DOM (no browser, no deps).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { configure } from '../src/data-url.js';

const LOCALES = new URL('../src/locales/', import.meta.url);
const jsonFetch = (value) => async () => ({ ok: true, status: 200, json: async () => value });

/* ------------------------------------------------------------- pure bits -- */

test('resolveTab and resolveKind fall back to the first option', async () => {
  const { resolveTab, TABS } = await import('../src/extras/stats.js');
  const { resolveKind } = await import('../src/screens/read.js');
  assert.deepEqual(TABS, ['summary', 'calendar', 'achievements', 'profile']);
  assert.equal(resolveTab('calendar'), 'calendar');
  assert.equal(resolveTab('nope'), 'summary');
  assert.equal(resolveTab(undefined), 'summary');
  assert.equal(resolveKind({ kind: 'dialogues' }), 'dialogues');
  assert.equal(resolveKind({}), 'readings');
});

/* --------------------------------------------------------------- redirects */

test('retired routes redirect (statistics to the matching tab, Anki to Más)', async () => {
  const { REDIRECTS, render } = await import('../src/screens/extras.js');
  assert.deepEqual(REDIRECTS, {
    // The Anki integration is gone: its old link lands on the Más menu.
    anki: 'extras',
    profile: 'extras/stats?tab=profile',
    progress: 'extras/stats?tab=calendar',
    achievements: 'extras/stats?tab=achievements',
  });
  for (const [area, target] of Object.entries(REDIRECTS)) {
    const calls = [];
    await render(null, { route: { segments: [area], params: {} }, navigate: (path, opts) => calls.push([path, opts]) });
    assert.deepEqual(calls, [[target, { replace: true }]], `${area} redirects`);
  }
});

test('the 30-day plan redirects to Home and dialogues redirect into Leer', async () => {
  const { REDIRECTS, render } = await import('../src/screens/learn.js');
  assert.equal(REDIRECTS.plan(), 'home');
  const cases = [
    [{ segments: ['plan'], params: {} }, 'home'],
    [{ segments: ['dialogues'], params: {} }, 'read?kind=dialogues'],
    [{ segments: ['dialogues'], params: { level: 'hsk2' } }, 'read?kind=dialogues&level=hsk2'],
    [{ segments: ['dialogues', 'dialogue-05'], params: {} }, 'read/dialogue/dialogue-05'],
    [{ segments: ['dialogues', 'dialogue-05'], params: { level: 'hsk3' } }, 'read/dialogue/dialogue-05?level=hsk3'],
  ];
  for (const [route, target] of cases) {
    const calls = [];
    await render(null, { route, navigate: (path, opts) => calls.push([path, opts]) });
    assert.deepEqual(calls, [[target, { replace: true }]], `${route.segments.join('/')} redirects`);
  }
});

/* -------------------------------------------------------- Progress screen -- */

test('Progress is one screen with four tabs; ?tab= opens the chosen one', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(LOCALES, 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: jsonFetch({ achievements: [] }) });

    const { render } = await import('../src/extras/stats.js');
    const container = new dom.FakeNode('div');
    const cleanup = await render(container, { route: { segments: [], params: {} }, navigate() {} });
    await dom.tick();

    const tabs = container.querySelectorAll('.stats-tab');
    assert.equal(tabs.length, 4, 'four tabs');
    // Summary is the default: summary cards + the chart box.
    assert.ok(container.querySelector('.stats-summary'), 'summary tab body');
    assert.deepEqual(tabs.filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.dataset.tab), ['summary']);

    // Switching tabs swaps the panel body (calendar: the week calendar view).
    tabs.find((b) => b.dataset.tab === 'calendar').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(container.querySelector('.progress-screen'), 'calendar tab body');
    assert.ok(!container.querySelector('.stats-summary'), 'summary body replaced');
    assert.deepEqual(tabs.filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.dataset.tab), ['calendar']);

    // Achievements tab renders the counter.
    tabs.find((b) => b.dataset.tab === 'achievements').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(container.querySelector('.achievements-count'), 'achievements tab body');

    // Profile tab renders the language picker.
    tabs.find((b) => b.dataset.tab === 'profile').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(container.querySelector('.profile-screen'), 'profile tab body');
    if (typeof cleanup === 'function') cleanup();
  } finally {
    dom.restore();
  }
});

test('?tab=profile opens the Profile tab straight away (old #/extras/profile link)', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', await loadMergedLocale(LOCALES, 'en'));
    configure({ base: new URL('../public/data/', import.meta.url).href, fetch: jsonFetch({ achievements: [] }) });
    const { render } = await import('../src/extras/stats.js');
    const container = new dom.FakeNode('div');
    await render(container, { route: { segments: [], params: { tab: 'profile' } }, navigate() {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(container.querySelector('.profile-screen'), 'profile tab body');
    assert.ok(!container.querySelector('.stats-summary'), 'summary not rendered');
  } finally {
    dom.restore();
  }
});

/* ----------------------------------------------------------- Leer filter -- */

async function readEnv(dom) {
  registerLocale('en', await loadMergedLocale(LOCALES, 'en'));
  configure({
    base: new URL('../public/data/', import.meta.url).href,
    fetch: async (url) => {
      const value = String(url).includes('dialogues') ? [] : [];
      return { ok: true, status: 200, json: async () => value };
    },
  });
  return import('../src/screens/read.js');
}

test('Leer lists readings with a "Lecturas | Diálogos" filter', async () => {
  const dom = installFakeDom();
  try {
    const { render } = await readEnv(dom);
    const container = new dom.FakeNode('div');
    await render(container, { route: { segments: [], params: {} }, navigate() {} });
    const chips = container.querySelectorAll('.btn.option').filter((b) => ['readings', 'dialogues'].includes(b.dataset.kind));
    assert.deepEqual(chips.map((b) => b.dataset.kind), ['readings', 'dialogues']);
    assert.equal(chips[0].getAttribute('aria-pressed'), 'true');
    assert.equal(chips[1].getAttribute('aria-pressed'), 'false');
  } finally {
    dom.restore();
  }
});

test('?kind=dialogues shows the dialogues list inside Leer', async () => {
  const dom = installFakeDom();
  try {
    const { render } = await readEnv(dom);
    const container = new dom.FakeNode('div');
    await render(container, { route: { segments: [], params: { kind: 'dialogues' } }, navigate() {} });
    const chips = container.querySelectorAll('.btn.option').filter((b) => ['readings', 'dialogues'].includes(b.dataset.kind));
    assert.equal(chips.find((b) => b.dataset.kind === 'dialogues').getAttribute('aria-pressed'), 'true');
    assert.ok(container.querySelector('.read-dialogues'), 'dialogues panel');
    assert.ok(container.querySelector('.dlg-wrap'), 'dialogues list from the dialogues module');
  } finally {
    dom.restore();
  }
});
