/**
 * auth-providers.test.mjs — the entry screen and #/extras/account follow the
 * providers the SERVER has (t_bae9dada):
 *   - `GET /auth/v1/settings` is asked once per session, with the public apikey,
 *     a 4 s timeout and a silent failure,
 *   - Email off: no form, no «or», no password-recovery note; only Google and
 *     the guest link,
 *   - Google off: no Google button,
 *   - no answer: the static list decides (both), as before,
 *   - the email form never flashes before the answer (a skeleton covers it),
 *   - a password session that cannot be renewed is treated as signed out, with
 *     the local data untouched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import {
  AUTH_SETTINGS_KEY,
  applyAuthSettings,
  createAuthSettings,
  parseAuthSettings,
} from '../src/auth/providers-settings.js';
import { PROVIDERS } from '../src/sync/providers.js';
import { createSync, SESSION_KEY } from '../src/sync/client.js';
import { createStorage, memoryDriver } from '../src/storage.js';
import { shouldShowLogin, render as renderLogin } from '../src/screens/login.js';

const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
const en = {
  app: { title: 'Chino' },
  ...readJson(new URL('../src/locales/en.d/account.json', import.meta.url)),
  ...readJson(new URL('../src/locales/en.d/login.json', import.meta.url)),
};
const CONFIG = { url: 'https://p.supabase.co', anonKey: 'public-key' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const ticks = async (n = 4) => {
  for (let i = 0; i < n; i += 1) await tick();
};
const settingsResponse = (external) => ({
  ok: true,
  status: 200,
  json: async () => ({ external, disable_signup: false, mailer_autoconfirm: true }),
});
const memorySessionStore = () => {
  const map = new Map();
  return {
    get: () => map.get(AUTH_SETTINGS_KEY) ?? null,
    set: (value) => map.set(AUTH_SETTINGS_KEY, value),
    map,
  };
};

/* ------------------------------------------------------------- the answer --- */

test('parseAuthSettings reads external.email and external.google', () => {
  assert.deepEqual(parseAuthSettings({ external: { email: false, google: true } }), { email: false, google: true });
  assert.deepEqual(parseAuthSettings({ external: { email: true, google: false } }), { email: true, google: false });
  assert.deepEqual(parseAuthSettings({ external: { google: false } }), { email: true, google: false });
  assert.equal(parseAuthSettings({}), null, 'no external block: no opinion');
  assert.equal(parseAuthSettings({ external: {} }), null, 'no provider flags: no opinion');
  assert.equal(parseAuthSettings(null), null);
});

test('applyAuthSettings narrows the static provider list, and leaves it alone without an answer', () => {
  const off = applyAuthSettings(PROVIDERS, { email: false, google: true });
  assert.equal(off.find((p) => p.id === 'password').enabled, false);
  assert.equal(off.find((p) => p.id === 'google').enabled, true);

  const noGoogle = applyAuthSettings(PROVIDERS, { email: true, google: false });
  assert.equal(noGoogle.find((p) => p.id === 'password').enabled, true);
  assert.equal(noGoogle.find((p) => p.id === 'google').enabled, false);

  assert.equal(applyAuthSettings(PROVIDERS, null), PROVIDERS, 'failed request: current behaviour');
});

/* ---------------------------------------------------------- one request --- */

test('the settings request is made once per session, with the public apikey', async () => {
  const calls = [];
  const store = memorySessionStore();
  const client = createAuthSettings({
    config: CONFIG,
    store,
    fetch: async (url, options) => {
      calls.push({ url: String(url), headers: options?.headers });
      return settingsResponse({ email: false, google: true });
    },
  });
  assert.deepEqual(await client.get(), { email: false, google: true });
  assert.deepEqual(await client.get(), { email: false, google: true });
  assert.equal(calls.length, 1, 'asked once');
  assert.equal(calls[0].url, 'https://p.supabase.co/auth/v1/settings');
  assert.equal(calls[0].headers.apikey, 'public-key');
  assert.ok(!('Authorization' in calls[0].headers), 'no session is needed');

  // A second screen (or a reload in the same tab) reuses the session cache.
  const again = createAuthSettings({
    config: CONFIG,
    store,
    fetch: async () => {
      throw new Error('the cache must answer');
    },
  });
  assert.deepEqual(await again.get(), { email: false, google: true });
  assert.ok(store.map.get(AUTH_SETTINGS_KEY).includes('"email":false'), 'kept in sessionStorage');
});

test('no configuration: no request at all', async () => {
  let calls = 0;
  const client = createAuthSettings({
    config: {},
    fetch: async () => {
      calls += 1;
      return settingsResponse({ email: true, google: true });
    },
  });
  assert.equal(await client.get(), null);
  assert.equal(calls, 0);
});

test('a network failure is silent and remembered for the page session', async () => {
  let calls = 0;
  const client = createAuthSettings({
    config: CONFIG,
    store: memorySessionStore(),
    fetch: async () => {
      calls += 1;
      throw new TypeError('Failed to fetch');
    },
  });
  assert.equal(await client.get(), null);
  assert.equal(await client.get(), null);
  assert.equal(calls, 1, 'no request storm');
});

test('an HTTP error is a silent failure too', async () => {
  const client = createAuthSettings({
    config: CONFIG,
    store: memorySessionStore(),
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  assert.equal(await client.get(), null);
});

test('a server that never answers times out (default 4 s, injectable) and keeps the static list', async () => {
  const client = createAuthSettings({
    config: CONFIG,
    store: memorySessionStore(),
    timeoutMs: 20,
    fetch: () => new Promise(() => {}), // hangs forever
  });
  const started = Date.now();
  assert.equal(await client.get(), null);
  assert.ok(Date.now() - started < 1000, 'gave up without blocking the screen');
});

/* ----------------------------------------------------------- the screens --- */

function installDom() {
  const dom = installFakeDom();
  registerLocale('en', en);
  return dom;
}

async function paintGate(container, ctx) {
  const cleanup = renderLogin(container, ctx);
  await ticks();
  return cleanup;
}

test('email off: the gate shows Google and the guest link only (no form, no «or», no recovery note)', async () => {
  const dom = installDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = await paintGate(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: CONFIG,
      authSettings: { get: async () => ({ email: false, google: true }) },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('form.password-form').length, 0);
    assert.equal(container.querySelectorAll('.password-form').length, 0);
    assert.equal(container.querySelectorAll('.password-form-hint').length, 0, 'no «if you forget your password»');
    assert.doesNotMatch(container.textContent, /Sign in or create an account/);
    assert.doesNotMatch(container.textContent, /If you forget your password/);
    assert.equal(container.querySelectorAll('.provider-button').length, 1);
    assert.equal(container.querySelectorAll('.provider-button')[0].attrs['data-provider'], 'google');
    assert.equal(container.querySelectorAll('.provider-or').length, 0);
    assert.equal(container.querySelectorAll('.login-guest').length, 1);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('email on: the gate offers the shared email form as before', async () => {
  const dom = installDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = await paintGate(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: CONFIG,
      authSettings: { get: async () => ({ email: true, google: true }) },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('form.password-form').length, 1);
    assert.equal(container.querySelectorAll('.provider-or').length, 1);
    assert.match(container.textContent, /If you forget your password/);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('google off: the Google button (and its «or») disappear', async () => {
  const dom = installDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = await paintGate(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: CONFIG,
      authSettings: { get: async () => ({ email: true, google: false }) },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('.provider-button').length, 0);
    assert.equal(container.querySelectorAll('.provider-or').length, 0);
    assert.equal(container.querySelectorAll('form.password-form').length, 1, 'the email form is still there');
    cleanup();
  } finally {
    dom.restore();
  }
});

test('no answer: the static list is painted (both providers)', async () => {
  const dom = installDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = await paintGate(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: CONFIG,
      authSettings: { get: async () => null },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('.provider-button').length, 1);
    assert.equal(container.querySelectorAll('form.password-form').length, 1);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('the email form never flashes: a skeleton holds the place until the answer', async () => {
  const dom = installDom();
  try {
    let answer;
    const pending = new Promise((resolve) => { answer = resolve; });
    const container = new dom.FakeNode('div');
    const cleanup = renderLogin(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: CONFIG,
      authSettings: { get: () => pending },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('form.password-form').length, 0, 'no form before the answer');
    assert.equal(container.querySelectorAll('.provider-button').length, 0, 'nothing is guessed');
    assert.equal(container.querySelectorAll('.login-skeleton').length, 1, 'the height is reserved');
    assert.equal(container.querySelector('.login-skeleton').attrs['aria-hidden'], 'true');
    assert.match(container.textContent, /Checking sign-in options/);
    assert.equal(container.querySelector('.login').attrs['aria-busy'], 'true');

    answer({ email: false, google: true });
    await ticks();
    assert.equal(container.querySelectorAll('.login-skeleton').length, 0);
    assert.equal(container.querySelectorAll('.provider-button').length, 1);
    assert.equal(container.querySelectorAll('form.password-form').length, 0);
    assert.notEqual(container.querySelector('.login').attrs['aria-busy'], 'true');
    cleanup();
  } finally {
    dom.restore();
  }
});

test('#/extras/account follows the server too: Email off leaves Google, Google off leaves the form', async () => {
  const dom = installDom();
  try {
    const { render: renderAccount } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = renderAccount(container, {
      authSettings: { get: async () => ({ email: false, google: true }) },
    });
    await ticks(8);
    assert.equal(container.dataset.state, 'signed-out');
    assert.equal(container.querySelectorAll('form.password-form').length, 0);
    assert.equal(container.querySelectorAll('.provider-button').length, 1);

    const other = new dom.FakeNode('div');
    const cleanup2 = renderAccount(other, {
      authSettings: { get: async () => ({ email: true, google: false }) },
    });
    await ticks(8);
    assert.equal(other.querySelectorAll('.provider-button').length, 0);
    assert.equal(other.querySelectorAll('form.password-form').length, 1, 'Email on: the form is back');
    if (typeof cleanup === 'function') cleanup();
    if (typeof cleanup2 === 'function') cleanup2();
  } finally {
    dom.restore();
  }
});

test('#/extras/account holds the space with a skeleton while it asks', async () => {
  const dom = installDom();
  try {
    const { render: renderAccount } = await import('../src/extras/account.js');
    let answer;
    const pending = new Promise((resolve) => { answer = resolve; });
    const container = new dom.FakeNode('div');
    const cleanup = renderAccount(container, { authSettings: { get: () => pending } });
    await ticks(4);
    assert.equal(container.dataset.state, 'signed-out');
    assert.equal(container.querySelectorAll('form.password-form').length, 0, 'no form before the answer');
    assert.equal(container.querySelectorAll('.account-skeleton').length, 1);
    answer({ email: true, google: true });
    await ticks(6);
    assert.equal(container.querySelectorAll('.account-skeleton').length, 0);
    assert.equal(container.querySelectorAll('form.password-form').length, 1);
    if (typeof cleanup === 'function') cleanup();
  } finally {
    dom.restore();
  }
});

/* ------------------------------------------- a dead password session --- */

const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;

test('a password session that cannot be renewed counts as signed out, and local data survives', async () => {
  const store = createStorage(memoryDriver());
  await store.set('meta', SESSION_KEY, {
    access_token: jwt(Math.floor(Date.now() / 1000) - 60),
    refresh_token: 'RT',
    email: 'yo@ejemplo.com',
  });
  await store.set('srs', '你好', { id: '你好', hanzi: '你好', reps: 3 });
  const syncClient = createSync({
    storage: store,
    config: CONFIG,
    // The Email provider is off on the server: the refresh is refused.
    fetch: async () => ({ ok: false, status: 400, json: async () => ({ code: 'email_provider_disabled' }) }),
  });
  assert.equal(
    await shouldShowLogin({ syncClient, store, config: CONFIG }),
    true,
    'the entry gate comes back',
  );
  assert.equal(await store.get('meta', SESSION_KEY), undefined, 'the dead session is dropped');
  assert.deepEqual(await store.get('srs', '你好'), { id: '你好', hanzi: '你好', reps: 3 }, 'local progress is untouched');

  const dom = installDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = await paintGate(container, {
      store,
      syncClient,
      config: CONFIG,
      authSettings: { get: async () => ({ email: false, google: true }) },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('form.password-form').length, 0);
    assert.equal(container.querySelectorAll('.provider-button').length, 1, 'Google is the way back in');
    cleanup();
  } finally {
    dom.restore();
  }
});
