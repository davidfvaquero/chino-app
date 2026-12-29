/**
 * review2-critical.test.mjs — regression tests for the critical findings of
 * docs/REVIEW-2.md. Each one fails if its fix is reverted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryDriver, createStorage } from '../src/storage.js';
import { exportAll } from '../src/backup.js';
import { migrateSecrets, isSecret } from '../src/secrets.js';
import { cleanGenerated } from '../scripts/lib/clean-data.mjs';
import { createSync } from '../src/sync/client.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- C4
test('C4: cleanGenerated keeps hand-made data and removes only build outputs', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-clean-'));
  const mk = (...parts) => fs.mkdirSync(path.join(out, ...parts), { recursive: true });
  const put = (rel) => {
    fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    fs.writeFileSync(path.join(out, rel), '{}');
  };
  mk('dict', 'shards');
  mk('strokes');
  mk('sentences');
  mk('hsk');
  put('manifest.json');
  put('files.json');
  mk('es', 'dict', 'shards');
  put('es/dict/shards/000.json');
  mk('lessons');
  put('lessons/hsk1/lesson-1.json');
  put('achievements.json');

  cleanGenerated(out);

  assert.equal(fs.existsSync(path.join(out, 'dict')), false);
  assert.equal(fs.existsSync(path.join(out, 'strokes')), false);
  assert.equal(fs.existsSync(path.join(out, 'sentences')), false);
  assert.equal(fs.existsSync(path.join(out, 'hsk')), false);
  assert.equal(fs.existsSync(path.join(out, 'manifest.json')), false);
  assert.equal(fs.existsSync(path.join(out, 'files.json')), false);
  assert.ok(fs.existsSync(path.join(out, 'es/dict/shards/000.json')), 'ES dictionary survives');
  assert.ok(fs.existsSync(path.join(out, 'lessons/hsk1/lesson-1.json')), 'lessons survive');
  assert.ok(fs.existsSync(path.join(out, 'achievements.json')), 'hand-made content survives');
  fs.rmSync(out, { recursive: true, force: true });
});

// ---------------------------------------------------------------- I18
test('I18: exportAll never includes a legacy settings.openrouterKey', async () => {
  const storage = createStorage(memoryDriver());
  await storage.set('settings', 'openrouterKey', 'sk-secret');
  await storage.set('settings', 'theme', 'dark');
  const exported = await exportAll(storage);
  const json = JSON.stringify(exported);
  assert.ok(!json.includes('sk-secret'), 'key must not leave the device');
  assert.equal(exported.stores.settings.theme, 'dark');
});

test('I18: migrateSecrets moves settings.openrouterKey to meta', async () => {
  const storage = createStorage(memoryDriver());
  await storage.set('settings', 'openrouterKey', 'sk-secret');
  await migrateSecrets(storage);
  assert.equal(await storage.get('settings', 'openrouterKey'), undefined);
  assert.equal(await storage.get('meta', 'openrouterKey'), 'sk-secret');
});

test('I18: isSecret covers the secret keys only', () => {
  assert.equal(isSecret('meta', 'openrouterKey'), true);
  assert.equal(isSecret('meta', 'installDate'), false);
  assert.equal(isSecret('settings', 'openrouterKey'), true);
  assert.equal(isSecret('settings', 'theme'), false);
  assert.equal(isSecret('progress', 'hsk1'), false);
});

test('I18: push never uploads a legacy settings.openrouterKey', async () => {
  const rows = [];
  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes('grant_type=password')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'T', user: { id: 'u1' } }) };
    }
    if (options.method === 'POST') {
      rows.push(...JSON.parse(options.body));
      return { ok: true, status: 201, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const storage = createStorage(memoryDriver());
  const sync = createSync({ fetch: fetchImpl, storage, config: { url: 'https://x.test', anonKey: 'k' } });
  await sync.signInWithPassword('a@b.c', 'hunter2-hunter2');
  await storage.set('settings', 'openrouterKey', 'sk-secret');
  await storage.set('settings', 'theme', 'dark');
  const res = await sync.push();
  assert.equal(res.ok, true);
  assert.equal(rows.some((r) => r.store === 'settings' && r.key === 'openrouterKey'), false);
  assert.equal(rows.some((r) => r.store === 'settings' && r.key === 'theme'), true);
});

test('I18: pull ignores a remote settings.openrouterKey row', async () => {
  const remote = [
    { store: 'settings', key: 'openrouterKey', value: 'sk-secret', updated_at: '2024-01-01T00:00:00Z', deleted: false },
  ];
  const fetchImpl = async (url) => {
    if (String(url).includes('grant_type=password')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'T', user: { id: 'u1' } }) };
    }
    return { ok: true, status: 200, json: async () => remote };
  };
  const storage = createStorage(memoryDriver());
  const sync = createSync({ fetch: fetchImpl, storage, config: { url: 'https://x.test', anonKey: 'k' } });
  await sync.signInWithPassword('a@b.c', 'hunter2-hunter2');
  const res = await sync.pull();
  assert.equal(res.ok, true);
  assert.equal(await storage.get('settings', 'openrouterKey'), undefined);
});
// ---------------------------------------------------------------- I2
// The lessons/tones half of I2 is covered by behaviour tests in
// review3-critical.test.mjs ("a second click on Finish does not announce the
// lesson twice" and the three I4 DOM cases). The exercise Continue button's own
// re-entrancy guard is driven here through exerciseView itself.
test('I2: a double click on the exercise Continue runs the next step once', async () => {
  const { installFakeDom } = await import('./helpers/fake-dom.mjs');
  const { registerLocale } = await import('../src/i18n.js');
  const { exerciseView } = await import('../src/learn/exercise-view.js');
  registerLocale('en', JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.d/learn.json'), 'utf8')));
  const dom = installFakeDom();
  try {
    const exercise = { type: 'choose', prompt: '谢谢 — ?', options: ['来', '谢谢', '水'], answer: '谢谢' };
    let continued = 0;
    const view = exerciseView(exercise, () => { continued += 1; }, { readings: new Map() });
    const option = view.querySelectorAll('.btn.option').find((btn) => btn.dataset.value === '谢谢');
    option.click();

    const again = view.querySelectorAll('.btn.primary')[0];
    assert.ok(again, 'the feedback offers a Continue button');
    again.click();
    again.click();
    assert.equal(continued, 1, 'the second click on Continue is ignored');
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------- I4 + I7
test('I7/M2: the data cache is stamped from the data, not fixed (I4 kept)', async () => {
  const { dataCacheVersion } = await import('../scripts/lib/data-version.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-datav-'));
  try {
    // Every source the SW serves cache-first must take part in the version.
    const sources = [
      'dict/shards/000.json',
      'dict/index-pinyin/a.json',
      'es/dict/shards/000.json',
      'search-es/a.json',
      'strokes/shards/000.json',
    ];
    for (const rel of sources) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), '[{"id":1}]');
    }
    const v1 = await dataCacheVersion(dir);
    assert.equal(await dataCacheVersion(dir), v1, 'same data -> same version (I4)');
    for (const rel of sources) {
      const original = fs.readFileSync(path.join(dir, rel), 'utf8');
      fs.writeFileSync(path.join(dir, rel), `${original} `);
      assert.notEqual(await dataCacheVersion(dir), v1, `${rel} rotates the cache (M2)`);
      fs.writeFileSync(path.join(dir, rel), original);
    }
    assert.equal(await dataCacheVersion(dir), v1, 'restoring the data restores the version');

    // No cache-first data (a build without a dictionary) is a hard error, not a
    // silent empty hash that would pin every client to a broken build.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-datav-empty-'));
    try {
      await assert.rejects(() => dataCacheVersion(empty), 'an empty data dir throws');
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('I7: the SW serves immutable data from the cache without a network trip', async () => {
  const src = fs
    .readFileSync(path.join(ROOT, 'sw.js'), 'utf8')
    .replace("const VERSION = 'dev';", "const VERSION = 'test';");
  const listeners = {};
  const fetched = [];
  const immutableHit = { from: 'cache' };
  const cachesStub = {
    open: async () => ({ put: async () => {}, add: async () => {} }),
    match: async (request) => (/\/data\/es\/dict\/shards\/000\.json$/.test(request.url) ? immutableHit : null),
    keys: async () => [],
    delete: async () => true,
  };
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'http://localhost' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fetchStub = async (request) => {
    fetched.push(request.url);
    const response = { ok: true, url: request.url, clone() { return this; } };
    return response;
  };
  class RequestStub {
    constructor(url) { this.url = String(url); this.method = 'GET'; this.mode = 'cors'; }
  }
  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', 'Response', 'URL', 'Request', src)(
    self, cachesStub, fetchStub, { error: () => ({ error: true }) }, URL, RequestStub,
  );

  const run = (url) => {
    let answered = null;
    listeners.fetch({
      request: new RequestStub(url),
      respondWith: (promise) => { answered = promise; },
      waitUntil: () => {},
    });
    return answered;
  };

  assert.equal(await run('http://localhost/data/es/dict/shards/000.json'), immutableHit, 'the cached shard answers');
  assert.deepEqual(fetched, [], 'immutable data never hits the network');

  const fresh = await run('http://localhost/data/lessons/hsk1/index.json');
  assert.deepEqual(fetched, ['http://localhost/data/lessons/hsk1/index.json'], 'mutable data revalidates once');
  assert.equal(fresh.url, 'http://localhost/data/lessons/hsk1/index.json', 'and the answer comes from the network');
});

test('M1: the SW hands the refresh to waitUntil before respondWith settles', () => {
  // A `waitUntil` called from inside the refresh `.then` throws
  // InvalidStateError in browsers that follow the spec (and the refresh is
  // silently lost). The fake event fails if it is called after respondWith.
  const src = fs
    .readFileSync(path.join(ROOT, 'sw.js'), 'utf8')
    .replace("const VERSION = 'dev';", "const VERSION = 'test';");
  const listeners = {};
  const cachesStub = {
    open: async () => ({ put: async () => {} }),
    match: async () => null,
    keys: async () => [],
    delete: async () => true,
  };
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'http://localhost' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fetchStub = async () => ({ ok: true, status: 200, clone() { return this; } });
  const ResponseStub = { error: () => ({ error: true }) };
  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', 'Response', 'URL', src)(self, cachesStub, fetchStub, ResponseStub, URL);

  const order = [];
  const event = {
    request: { url: 'http://localhost/data/dict/manifest.json', method: 'GET' },
    respondWith() { this.responded = true; order.push('respondWith'); },
    waitUntil() {
      if (this.responded) throw new Error('waitUntil called after respondWith');
      order.push('waitUntil');
    },
  };
  listeners.fetch(event);
  assert.deepEqual(order, ['waitUntil', 'respondWith'], 'waitUntil must come first');
});

/** Loads sw.js with a fake `caches`/`fetch` and returns the fetch listener plus
 *  the response the fake network hands back. */
function makeSwHarness({ put }) {
  const src = fs
    .readFileSync(path.join(ROOT, 'sw.js'), 'utf8')
    .replace("const VERSION = 'dev';", "const VERSION = 'test';");
  const listeners = {};
  const cachesStub = {
    open: async () => ({ put }),
    match: async () => null,
    keys: async () => [],
    delete: async () => true,
  };
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'http://localhost' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const networkResponse = { ok: true, status: 200, fromNetwork: true, clone() { return this; } };
  const fetchStub = async () => networkResponse;
  const ResponseStub = { error: () => ({ error: true }) };
  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', 'Response', 'URL', src)(self, cachesStub, fetchStub, ResponseStub, URL);
  return { listeners, networkResponse };
}

test('I1: a failed cache.put does not fail the response the network gave', async () => {
  // `put` fails on every shard once the origin quota is full (the chat keeps
  // ~1 GB of WebLLM weights in the Cache API). The page must still get the
  // network response, not Response.error().
  const { listeners, networkResponse } = makeSwHarness({
    put: async () => { throw new Error('QuotaExceededError'); },
  });
  let responded = null;
  let network = null;
  listeners.fetch({
    request: { url: 'http://localhost/data/lessons/hsk1/lesson-01.json', method: 'GET' },
    respondWith(promise) { responded = promise; },
    waitUntil(promise) { network = promise; },
  });
  assert.equal(await responded, networkResponse, 'the network response reaches the page');
  await network; // and the rejected put is swallowed by the waitUntil chain
});

test('I1: waitUntil still covers the cache write (the put is inside the chain)', async () => {
  let releasePut;
  const putDone = new Promise((resolve) => { releasePut = resolve; });
  const { listeners } = makeSwHarness({ put: () => putDone });
  let network = null;
  listeners.fetch({
    request: { url: 'http://localhost/data/lessons/hsk1/lesson-01.json', method: 'GET' },
    respondWith() {},
    waitUntil(promise) { network = promise; },
  });
  let settled = false;
  network.then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(settled, false, 'waitUntil waits for the cache write');
  releasePut();
  await network;
  assert.equal(settled, true);
});

test('I1/M2: a new build offers the Reload banner instead of reloading mid-session', async () => {
  const { registerServiceWorker } = await import('../src/pwa.js');
  const { installFakeDom } = await import('./helpers/fake-dom.mjs');
  const { registerLocale } = await import('../src/i18n.js');
  const realNavigator = globalThis.navigator;
  const hadLocation = 'location' in globalThis;
  const realLocation = globalThis.location;
  const run = async (hasController, waiting) => {
    const dom = installFakeDom();
    registerLocale('en', { pwa: { update: 'A new version is ready.', reload: 'Reload' } });
    const listeners = {};
    let reloads = 0;
    const messages = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          controller: hasController ? {} : null,
          register: async () => ({
            waiting: waiting ? { postMessage: (message) => messages.push(message) } : null,
            addEventListener: () => {},
          }),
          addEventListener: (type, fn) => { listeners[type] = fn; },
        },
      },
    });
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { protocol: 'https:', pathname: '/', search: '', reload: () => { reloads += 1; } },
    });
    registerServiceWorker();
    await new Promise((resolve) => setTimeout(resolve, 0)); // the waiting check is async
    const banner = globalThis.document.getElementById('sw-update');
    if (banner) banner.querySelector('button').click();
    return { reloads: () => reloads, banner, messages, listeners, dom };
  };
  try {
    const first = await run(false, false);
    assert.equal(first.banner, null, 'a first visit must not offer an update (I1)');
    assert.equal(first.reloads(), 0, 'a first visit must not reload');
    first.dom.restore();

    // A new build waits: the banner offers the reload and the click asks the
    // worker to take over; the page reloads on controllerchange, never before.
    const update = await run(true, true);
    assert.ok(update.banner, 'a real update shows the "new version" banner');
    assert.match(update.banner.textContent, /A new version is ready/);
    assert.deepEqual(update.messages, ['SKIP_WAITING'], 'the waiting worker is asked to activate');
    assert.equal(update.reloads(), 0, 'no reload before the new worker controls the page');
    update.listeners.controllerchange?.();
    assert.equal(update.reloads(), 1, 'the page reloads once the new worker is in charge');
    update.dom.restore();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: realNavigator });
    if (hadLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: realLocation });
    else delete globalThis.location;
  }
});

// ---------------------------------------------------------------- I7
test('I7: the licence and attribution ship with the build', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-build-'));
  try {
    execFileSync(process.execPath, ['scripts/build.mjs'], {
      cwd: ROOT,
      env: { ...process.env, OUT_DIR: out },
      stdio: 'pipe',
    });
    assert.ok(fs.existsSync(path.join(out, 'CREDITS.md')), 'CREDITS.md is copied');
    assert.ok(fs.existsSync(path.join(out, 'data/es/dict/LICENSE.md')), 'the ES dict licence ships');
    const lic = fs.readFileSync(path.join(out, 'data/es/dict/LICENSE.md'), 'utf8');
    assert.match(lic, /by-sa\/4\.0/);
    assert.match(lic, /CC-CEDICT/);
    // I7: the built service worker carries a data-derived cache name.
    const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
    assert.match(sw, /const DATA_CACHE = 'chino-data-[0-9a-f]{12}'/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('I7: Ajustes links to the licence and to CC-CEDICT', async () => {
  const { installFakeDom } = await import('./helpers/fake-dom.mjs');
  const { registerLocale } = await import('../src/i18n.js');
  registerLocale('en', JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.json'), 'utf8')));
  registerLocale('en', JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.d/settings.json'), 'utf8')));
  const dom = installFakeDom();
  try {
    const { render } = await import('../src/extras/settings.js');
    const container = new dom.FakeNode('div');
    await render(container, { route: { name: 'extras', segments: ['settings'] }, navigate() {} });
    await dom.tick();
    const hrefs = container.querySelectorAll('a').map((link) => link.getAttribute('href'));
    assert.ok(hrefs.some((href) => /creativecommons\.org\/licenses\/by-sa\/4\.0/.test(href)), `CC BY-SA licence link, got ${hrefs.join(', ')}`);
    assert.ok(hrefs.some((href) => /mdbg\.net/.test(href)), `CC-CEDICT source link, got ${hrefs.join(', ')}`);
    assert.ok(hrefs.some((href) => /LICENSE\.md$/.test(href)), 'the shipped ES dictionary licence is linked');
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------- I15
test('I15: the rows sheet prints the pinyin even with steps off', async () => {
  const { planWorksheet, drawWorksheetPage } = await import('../src/extras/worksheet-rows.js');
  const plan = planWorksheet([{ character: '你', pinyin: 'nǐ', strokes: 7 }], {
    showSteps: false,
    showPinyin: true,
  });
  const texts = [];
  const ctx = new Proxy({}, {
    get: (target, prop) => {
      if (prop === 'fillText') return (text) => texts.push(text);
      if (prop === 'measureText') return () => ({ width: 10 });
      return () => {};
    },
    set: () => true,
  });
  drawWorksheetPage(ctx, plan.pages[0], plan, {});
  assert.ok(texts.includes('nǐ'), `pinyin printed, got: ${texts.join(', ')}`);
});

// ---------------------------------------------------------------- I9
test('I9: a card added from the dictionary keeps the Spanish gloss', async () => {
  const { makeCard } = await import('../src/srs.js');
  const card = makeCard({ simp: '你', pinyin: 'nǐ', defs: ['you'], defsEs: ['tú'], source: 'dict' });
  assert.deepEqual(card.meaningEs, ['tú']);
  assert.deepEqual(card.defs, ['you']);
  const bare = makeCard({ simp: '你', defs: ['you'] });
  assert.deepEqual(bare.meaningEs, [], 'no translation still yields an array');
});

test('I9: review prefers the Spanish gloss in locale es', async () => {
  const { cardMeaning } = await import('../src/screens/review.js');
  const card = { hanzi: '你', defs: ['you'], meaningEs: ['tú'] };
  assert.deepEqual(cardMeaning(card, 'es'), ['tú'], 'es shows the Spanish gloss first');
  assert.deepEqual(cardMeaning(card, 'en'), ['you'], 'en keeps the English gloss');
  assert.deepEqual(cardMeaning({ hanzi: '你', defs: ['you'], meaningEs: [] }, 'es'), ['you'], 'no translation falls back');
  assert.deepEqual(cardMeaning({ hanzi: '你' }, 'es'), [], 'a bare card has no gloss');
});
