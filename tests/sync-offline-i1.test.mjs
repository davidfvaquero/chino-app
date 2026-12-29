/**
 * sync-offline-i1.test.mjs — REVIEW-app-chino I1 + offline/server-down checks:
 *   - without a session, local writes never fill syncState.queue,
 *   - a leftover big queue is dropped on boot when there is no session,
 *   - a dead server never throws or blocks local use,
 *   - the Account screen warns "server is not responding" while data stays local.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createStorage, memoryDriver } from '../src/storage.js';
import { createSync, STATE_KEY } from '../src/sync/client.js';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale, setLocale } from '../src/i18n.js';

const CONFIG = { url: 'https://demo.supabase.co', anonKey: 'public-anon-key' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));

test('I1: attach() without a session never fills syncState.queue', async () => {
  const store = createStorage(memoryDriver());
  let calls = 0;
  const sync = createSync({
    fetch: async () => { calls += 1; throw new TypeError('Failed to fetch'); },
    storage: store,
    now: () => 1000,
    config: CONFIG,
  });
  sync.attach();
  for (let i = 0; i < 30; i += 1) await store.set('srs', `d${i}`, { id: `d${i}` });
  await store.remove('srs', 'd0');

  assert.equal((await store.get('meta', STATE_KEY))?.queue?.length ?? 0, 0, 'queue stays empty');
  assert.equal(await sync.pending(), 0);
  assert.equal(calls, 0, 'no network and no timer push for a guest');
});

test('I1 migration: a big leftover queue without a session is emptied on boot', async () => {
  const store = createStorage(memoryDriver());
  const old = {
    updatedAt: { 'srs\u0000d1': 123 },
    deleted: {},
    lastSync: 1000,
    queue: Array.from({ length: 500 }, (_, i) => ({ store: 'srs', key: `d${i}`, value: { id: `d${i}` } })),
  };
  await store.set('meta', STATE_KEY, old);
  const sync = createSync({ fetch: async () => { throw new Error('offline'); }, storage: store, config: CONFIG });

  const result = await sync.pruneQueue();
  assert.deepEqual(result, { ok: true, cleared: 500 });
  const state = await store.get('meta', STATE_KEY);
  assert.deepEqual(state.queue, []);
  assert.equal(state.updatedAt['srs\u0000d1'], 123, 'sync bookkeeping survives');
});

test('I1 migration: with a session the queue is kept (it will be pushed)', async () => {
  const store = createStorage(memoryDriver());
  const old = { updatedAt: {}, deleted: {}, lastSync: 1, queue: [{ store: 'srs', key: 'd1', value: {} }] };
  await store.set('meta', STATE_KEY, old);
  await store.set('meta', 'syncSession', { access_token: 'AT', refresh_token: 'R' });
  const sync = createSync({ fetch: async () => { throw new Error('offline'); }, storage: store, config: CONFIG });

  assert.equal((await sync.pruneQueue()).cleared, 0);
  assert.equal((await store.get('meta', STATE_KEY)).queue.length, 1);
});

test('a dead server never throws: syncNow reports offline and local data still works', async () => {
  const store = createStorage(memoryDriver());
  const sync = createSync({
    fetch: async () => { throw new TypeError('Failed to fetch'); },
    storage: store,
    now: () => 1000,
    config: CONFIG,
  });
  await store.set('meta', 'syncSession', { access_token: 'AT', refresh_token: 'R', email: 'a@b.c' });
  sync.attach();

  await store.set('settings', 'theme', 'dark');
  assert.equal(await sync.pending(), 1, 'signed-in write is queued while offline');
  const now = await sync.syncNow();
  assert.equal(now.ok, false);
  assert.equal(now.reason, 'offline');
  assert.equal(await store.get('settings', 'theme'), 'dark', 'local data intact');
  assert.equal(await sync.pending(), 1, 'change kept for later');
  assert.equal((await sync.ping()).ok, false);
});

test('Account screen warns when the server does not answer, keeping the local copy', async () => {
  const dom = installFakeDom();
  const storage = (await import('../src/storage.js')).default;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    registerLocale('es', { app: { title: 'Chino' }, ...readJson(new URL('../src/locales/es.d/account.json', import.meta.url)) });
    setLocale('es');
    await storage.set('meta', 'syncSession', { access_token: 'AT', refresh_token: 'R', email: 'a@b.c' });
    const { render } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = render(container, { navigate() {} });
    for (let i = 0; i < 15; i += 1) await tick();
    assert.equal(container.dataset.state, 'signed-in');
    assert.match(container.textContent, /El servidor no responde, tus datos siguen guardados en este aparato\./);
    if (typeof cleanup === 'function') cleanup();
    await storage.remove('meta', 'syncSession');
  } finally {
    globalThis.fetch = prevFetch;
    dom.restore();
  }
});
