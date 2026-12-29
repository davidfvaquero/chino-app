/**
 * login-gate.test.mjs — entry sign-in screen (t_5b57eaf4):
 *   - the boot decision: configured + no session -> gate; session, guest or
 *     empty config -> app (and an empty config makes no request),
 *   - providers: a disabled provider paints no button and no "or" separator,
 *   - OAuth return parsing vs the normal `#/route` hashes,
 *   - the gate reuses the shared email + password form and never stores the
 *     password, and its guest choice is remembered until sign out.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { loadMergedLocale } from '../scripts/build-locales.mjs';
import {
  PROVIDERS,
  enabledOAuthProviders,
  hasPasswordForm,
  oauthAuthorizeUrl,
  parseOAuthReturn,
  cleanOAuthUrl,
  rememberOAuthReturn,
  takeOAuthReturn,
  signInWithOAuth,
  takeVerifier,
  challengeFor,
} from '../src/sync/providers.js';
import { createSync, GUEST_KEY, SESSION_KEY } from '../src/sync/client.js';
import { createStorage, memoryDriver } from '../src/storage.js';
import storage from '../src/storage.js';
import { gateState, shouldShowLogin, render, GATE_KEY, tokenExpiry } from '../src/screens/login.js';

const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
const enLogin = readJson(new URL('../src/locales/en.d/login.json', import.meta.url));
const enAccount = readJson(new URL('../src/locales/en.d/account.json', import.meta.url));
const en = { app: { title: 'Chino' }, ...enAccount, ...enLogin };

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
/** The password form is in the static list (N4); the server can turn it off. */
const withPassword = (providers = PROVIDERS) =>
  providers.map((provider) => (provider.id === 'password' ? { ...provider, enabled: true } : provider));
/** No answer from the server: the static provider list decides, no request. */
const NO_SETTINGS = { get: async () => null };
/** The server with only Google on (the recommended setup, docs/SYNC.md). */
const GOOGLE_ONLY = { get: async () => ({ email: false, google: true }) };

/* ------------------------------------------------------------- providers --- */

test('google is enabled: its button is the one the gate paints', () => {
  assert.equal(PROVIDERS.find((provider) => provider.id === 'google')?.enabled, true);
  assert.deepEqual(enabledOAuthProviders().map((provider) => provider.id), ['google']);
});

test('the server with Email off leaves only Google: no form, no «or», no password note', async () => {
  assert.equal(hasPasswordForm(withPassword()), true, 'the static list keeps the form');
  const dom = installLoginDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      config: { url: 'https://p.supabase.co', anonKey: 'k' },
      authSettings: GOOGLE_ONLY,
      onDone() {},
    });
    for (let i = 0; i < 3; i += 1) await tick();
    assert.equal(container.querySelectorAll('form.password-form').length, 0, 'no password form');
    assert.equal(container.querySelectorAll('.password-form').length, 0);
    assert.equal(container.querySelectorAll('.provider-button').length, 1, 'Google is still offered');
    assert.equal(container.querySelectorAll('.provider-or').length, 0, 'no «or» without a form');
    assert.doesNotMatch(container.textContent, /Sign in or create an account/);
    assert.doesNotMatch(container.textContent, /If you forget your password/);
    assert.equal(container.querySelectorAll('.login-guest').length, 1, 'the guest link stays');
    cleanup();
  } finally {
    dom.restore();
  }
});

test('oauthAuthorizeUrl points at the Supabase authorize endpoint', () => {
  assert.equal(
    oauthAuthorizeUrl('google', { config: { url: 'https://p.supabase.co/' }, redirect: 'https://app.test/chino/' }),
    'https://p.supabase.co/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Fapp.test%2Fchino%2F',
  );
});

/* ------------------------------------------------------------ OAuth return --- */

test('a link with #access_token is ignored: no session is adopted (login CSRF)', () => {
  assert.equal(parseOAuthReturn({ hash: '#access_token=AT&refresh_token=RT&expires_in=3600' }), null);
});

test('the OAuth sign in uses PKCE: verifier + S256 challenge, and no implicit flow', async () => {
  const assigned = [];
  const memory = new Map();
  const verifierStore = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
    removeItem: (key) => memory.delete(key),
  };
  const url = await signInWithOAuth('google', {
    config: { url: 'https://p.supabase.co' },
    location: { origin: 'https://app.test', pathname: '/chino/', assign: (to) => assigned.push(to) },
    verifierStore,
  });
  assert.equal(assigned[0], url, 'the browser is sent to the provider');
  assert.ok(url.includes('code_challenge_method=s256'));
  const challenge = new URL(url).searchParams.get('code_challenge');
  assert.ok(challenge && challenge.length >= 40, 'a S256 challenge travels');
  const verifier = takeVerifier(verifierStore);
  assert.ok(verifier && verifier.length >= 43, 'the verifier waits for the return');
  assert.equal(await challengeFor(verifier), challenge, 'challenge = sha256(verifier)');
  assert.equal(takeVerifier(verifierStore), null, 'read once, then cleared');
});

test('parseOAuthReturn reads the PKCE code and provider errors', () => {
  assert.deepEqual(parseOAuthReturn({ search: '?code=abc&state=x' }), { kind: 'code', code: 'abc' });
  assert.deepEqual(parseOAuthReturn({ hash: '#error=access_denied&error_description=nope' }), {
    kind: 'error',
    error: 'nope',
  });
});

test('parseOAuthReturn never mistakes a hash route for an OAuth return', () => {
  for (const hash of ['', '#', '#/home', '#/extras/account', '#/learn/hsk1/lesson-1?step=2']) {
    assert.equal(parseOAuthReturn({ hash }), null, `${hash} is a route`);
  }
  assert.equal(parseOAuthReturn({ search: '?lang=es' }), null);
});

test('cleanOAuthUrl drops the tokens and returns to #/home', () => {
  assert.equal(cleanOAuthUrl('/chino-app/'), '/chino-app/#/home');
});

test('cleanOAuthUrl can return to the screen the sign in started from', () => {
  assert.equal(cleanOAuthUrl('/chino-app/', '#/extras/account'), '/chino-app/#/extras/account');
});

test('the OAuth return target is remembered, read once and validated', () => {
  const memory = new Map();
  const store = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
    removeItem: (key) => memory.delete(key),
  };
  assert.equal(takeOAuthReturn(store), '#/home', 'nothing remembered: Home');
  rememberOAuthReturn('#/extras/account', store);
  assert.equal(takeOAuthReturn(store), '#/extras/account');
  assert.equal(takeOAuthReturn(store), '#/home', 'read once, then cleared');
  rememberOAuthReturn('javascript:alert(1)', store);
  assert.equal(takeOAuthReturn(store), '#/home', 'only a route hash is accepted');
});

/* -------------------------------------------------------------- boot gate --- */

test('gateState: configured + no session shows the gate', () => {
  assert.equal(gateState({ configured: true, session: null, guest: false }), 'login');
});

test('gateState: a session, a remembered guest or an empty config goes to the app', () => {
  assert.equal(gateState({ configured: true, session: { access_token: 'AT' } }), 'app');
  assert.equal(gateState({ configured: true, session: null, guest: true }), 'app');
  assert.equal(gateState({ configured: false, session: null, guest: false }), 'app');
});

test('shouldShowLogin with an empty config never calls fetch', async () => {
  let calls = 0;
  const syncClient = {
    getSession: async () => null,
    signInWithPassword: async () => ({ ok: false }),
    signUpWithPassword: async () => ({ ok: false }),
  };
  globalThis.fetch = () => {
    calls += 1;
    throw new Error('no request in a local-only build');
  };
  const store = createStorage(memoryDriver());
  assert.equal(await shouldShowLogin({ syncClient, store, config: {} }), false);
  assert.equal(calls, 0);
  delete globalThis.fetch;
});

test('shouldShowLogin remembers the guest choice and forgets it on sign out', async () => {
  const driver = memoryDriver();
  const store = createStorage(driver);
  const syncClient = createSync({ fetch: async () => { throw new Error('offline'); }, storage: store, config: { url: 'https://p.supabase.co', anonKey: 'k' } });

  const configured = { url: 'https://p.supabase.co', anonKey: 'k' };
  assert.equal(await shouldShowLogin({ syncClient, store, config: configured }), true);

  await store.set('meta', GUEST_KEY, true);
  assert.equal(await shouldShowLogin({ syncClient, store, config: configured }), false);
  assert.equal(await shouldShowLogin({ syncClient, store, config: {} }), false, 'local build never gates');

  await syncClient.adoptSession({ access_token: 'AT', refresh_token: 'RT' });
  assert.equal(await shouldShowLogin({ syncClient, store, config: configured }), false);

  await syncClient.signOut();
  assert.equal(await syncClient.getSession(), null);
  assert.equal(await store.get('meta', GUEST_KEY), undefined, 'sign out clears the guest choice');
  assert.equal(await shouldShowLogin({ syncClient, store, config: configured }), true, 'gate is back');
});

/* ------------------------------------------------ gate v2 / dead sessions --- */

const CONFIG = { url: 'https://p.supabase.co', anonKey: 'k' };
const jwt = (exp) =>
  `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;

test('the gate migration runs once: an old "without an account" choice is forgotten', async () => {
  const store = createStorage(memoryDriver());
  const syncClient = { getSession: async () => null };
  await store.set('meta', GUEST_KEY, true); // saved by the previous build

  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), true, 'the gate shows again');
  assert.equal(await store.get('meta', GUEST_KEY), undefined, 'the old choice is gone');
  assert.equal(await store.get('meta', GATE_KEY), 2);

  // From now on "continue without an account" is remembered as usual.
  await store.set('meta', GUEST_KEY, true);
  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), false);
  assert.equal(await store.get('meta', GUEST_KEY), true, 'a new choice survives the next boot');
});

test('a valid session opens the app without asking the server', async () => {
  const store = createStorage(memoryDriver());
  async function getSession() {
    return store.get('meta', SESSION_KEY);
  }
  await store.set('meta', SESSION_KEY, { access_token: jwt(Math.floor(Date.now() / 1000) + 3600), refresh_token: 'RT' });
  let calls = 0;
  const syncClient = createSync({
    storage: store,
    config: CONFIG,
    fetch: async () => { calls += 1; throw new Error('no request for a live token'); },
  });
  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), false);
  assert.equal(calls, 0, 'a live token is not refreshed');
});

test('an expired session the server rejects counts as no session: cleared, gate shows', async () => {
  const store = createStorage(memoryDriver());
  await store.set('meta', SESSION_KEY, { access_token: jwt(Math.floor(Date.now() / 1000) - 60), refresh_token: 'RT' });
  const syncClient = createSync({
    storage: store,
    config: CONFIG,
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: 'invalid_grant' }) }),
  });
  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), true);
  assert.equal(await store.get('meta', SESSION_KEY), undefined, 'the dead session is dropped');
});

test('an expired session refreshes fine: the app opens with the new token', async () => {
  const store = createStorage(memoryDriver());
  await store.set('meta', SESSION_KEY, { access_token: jwt(Math.floor(Date.now() / 1000) - 60), refresh_token: 'RT' });
  const fresh = { access_token: jwt(Math.floor(Date.now() / 1000) + 3600), refresh_token: 'RT2' };
  const syncClient = createSync({
    storage: store,
    config: CONFIG,
    fetch: async () => ({ ok: true, status: 200, json: async () => fresh }),
  });
  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), false);
});

test('offline with an expired session: keep it and open the app (no blocking)', async () => {
  const store = createStorage(memoryDriver());
  const session = { access_token: jwt(Math.floor(Date.now() / 1000) - 60), refresh_token: 'RT' };
  await store.set('meta', SESSION_KEY, session);
  const syncClient = createSync({
    storage: store,
    config: CONFIG,
    fetch: async () => { throw new Error('offline'); },
  });
  assert.equal(await shouldShowLogin({ syncClient, store, config: CONFIG }), false, 'the app opens');
  assert.deepEqual(await store.get('meta', SESSION_KEY), session, 'the session is kept for later');
});

test('tokenExpiry reads the JWT exp and ignores anything that is not one', () => {
  const now = 1_800_000_000_000;
  assert.equal(tokenExpiry(jwt(1_800_000_000)), now);
  assert.equal(tokenExpiry('not-a-jwt'), null);
  assert.equal(tokenExpiry(null), null);
});

/* --------------------------------------------------------- login screen UI --- */

function installLoginDom() {
  const dom = installFakeDom();
  registerLocale('en', en);
  return dom;
}

test('the gate paints the app name, the shared form and the guest link', async () => {
  const dom = installLoginDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      providers: withPassword(),
      authSettings: NO_SETTINGS,
      onDone() {},
    });
    for (let i = 0; i < 3; i += 1) await tick();
    assert.equal(container.querySelectorAll('form.password-form').length, 1);
    assert.match(container.textContent, /Chino/);
    assert.match(container.textContent, /Continue without an account/);
    assert.match(container.textContent, /If you forget your password/);
    const alert = container.querySelector('.password-form-error');
    assert.equal(alert.attrs.role, 'alert');
    assert.equal(alert.attrs['aria-live'], 'assertive');
    cleanup();
  } finally {
    dom.restore();
  }
});

test('a disabled provider paints no button and no separator', async () => {
  const dom = installLoginDom();
  try {
    const providers = PROVIDERS.map((provider) => ({ ...provider, enabled: false }));
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      providers,
      authSettings: NO_SETTINGS,
      config: { url: 'https://p.supabase.co', anonKey: 'k' },
      onDone() {},
    });
    assert.equal(container.querySelectorAll('.provider-button').length, 0);
    assert.equal(container.querySelectorAll('.provider-or').length, 0);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('the Google button sits above the email form and uses the provider label', async () => {
  const dom = installLoginDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      providers: withPassword(),
      authSettings: NO_SETTINGS,
      config: { url: 'https://p.supabase.co', anonKey: 'k' },
      onDone() {},
    });
    for (let i = 0; i < 3; i += 1) await tick();
    const buttons = container.querySelectorAll('.provider-button');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].attrs['data-provider'], 'google');
    assert.equal(buttons[0].textContent.trim(), 'Continue with Google');
    const order = container
      .descendants()
      .filter((node) => node.classList?.contains('provider-button') || node.classList?.contains('password-form'))
      .map((node) => (node.classList.contains('provider-button') ? 'button' : 'form'));
    assert.deepEqual(order, ['button', 'form'], 'Google above, email form below');
    cleanup();
  } finally {
    dom.restore();
  }
});

test('the Google button carries the four-colour inline «G», 20 px and decorative', async () => {
  const dom = installLoginDom();
  try {
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      authSettings: NO_SETTINGS,
      config: { url: 'https://p.supabase.co', anonKey: 'k' },
      onDone() {},
    });
    for (let i = 0; i < 3; i += 1) await tick();
    const button = container.querySelector('.provider-button');
    const svg = button.querySelector('svg');
    assert.ok(svg, 'the icon lives in the DOM of the button');
    assert.equal(svg.attrs['aria-hidden'], 'true');
    assert.equal(svg.attrs.width, '20');
    assert.equal(svg.attrs.height, '20');
    assert.deepEqual(
      svg.querySelectorAll('path').map((path) => path.attrs.fill).sort(),
      ['#34A853', '#4285F4', '#EA4335', '#FBBC05'],
    );
    cleanup();
  } finally {
    dom.restore();
  }
});

test('an enabled provider paints its button and the "or" separator', async () => {
  const dom = installLoginDom();
  try {
    const providers = withPassword(PROVIDERS.map((provider) => (provider.id === 'google' ? { ...provider, enabled: true } : provider)));
    const container = new dom.FakeNode('div');
    const cleanup = render(container, {
      store: createStorage(memoryDriver()),
      syncClient: {},
      providers,
      config: { url: 'https://p.supabase.co', anonKey: 'k' },
      onDone() {},
    });
    for (let i = 0; i < 3; i += 1) await tick();
    const buttons = container.querySelectorAll('.provider-button');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].attrs['data-provider'], 'google');
    assert.equal(container.querySelectorAll('.provider-or').length, 1);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('the password is sent once, never stored; sign in continues into the app', async () => {
  const dom = installLoginDom();
  try {
    const store = createStorage(memoryDriver());
    const config = { url: 'https://p.supabase.co', anonKey: 'k' };
    const calls = [];
    const syncClient = createSync({
      storage: store,
      config,
      fetch: async (url, options) => {
        calls.push({ url: String(url), body: options?.body });
        return { ok: true, status: 200, json: async () => ({ access_token: 'AT', refresh_token: 'RT', user: { email: 'a@b.c' } }) };
      },
    });
    let done = 0;
    const container = new dom.FakeNode('div');
    const cleanup = render(container, { store, syncClient, providers: withPassword(), authSettings: NO_SETTINGS, config, onDone: () => { done += 1; } });

    for (let i = 0; i < 3; i += 1) await tick();
    const password = 'supersecret9';
    container.querySelector('#login-email').value = 'a@b.c';
    container.querySelector('#login-password').value = password;
    const form = container.querySelector('form.password-form');
    form.onsubmit({ preventDefault() {} });
    await tick();

    assert.equal(done, 1, 'sign in opens the app');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /grant_type=password/);
    assert.match(String(calls[0].body), /supersecret9/);

    const seen = [];
    for (const name of ['meta', 'settings', 'srs', 'progress', 'gamification']) {
      for (const { value } of await store.list(name)) seen.push(JSON.stringify(value));
    }
    assert.ok(!seen.some((value) => value.includes(password)), 'the password must not be stored anywhere');
    assert.equal(container.querySelector('#login-password').value, '', 'the field is empty after signing in');
    assert.equal(await store.get('meta', GUEST_KEY), undefined);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('"Continue without an account" stores the guest choice and opens the app', async () => {
  const dom = installLoginDom();
  try {
    const store = createStorage(memoryDriver());
    let done = 0;
    const container = new dom.FakeNode('div');
    const cleanup = render(container, { store, syncClient: {}, authSettings: NO_SETTINGS, onDone: () => { done += 1; } });
    container.querySelector('.login-guest').click();
    await tick();
    assert.equal(await store.get('meta', GUEST_KEY), true);
    assert.equal(done, 1);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('#/extras/account uses the same password form component', async () => {
  const dom = installFakeDom();
  try {
    registerLocale('en', en);
    const { render: renderAccount } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = renderAccount(container, { providers: withPassword(), authSettings: NO_SETTINGS });
    for (let i = 0; i < 10; i += 1) await tick();

    assert.equal(container.dataset.state, 'signed-out', 'a configured account screen offers sign in');
    assert.equal(container.querySelectorAll('form.password-form').length, 1, 'it reuses the shared password form');
    assert.ok(container.querySelector('#account-email'), 'the email field is prefixed for this screen');
    assert.ok(container.querySelector('#account-password'), 'the password field is prefixed for this screen');
    // The Google button is the same shared component as on the entry screen,
    // above the email form and with the «or» separator between them.
    const buttons = container.querySelectorAll('.provider-button');
    assert.equal(buttons.length, 1, 'signed out: the Google button is offered');
    assert.equal(buttons[0].attrs['data-provider'], 'google');
    assert.ok(buttons[0].querySelector('svg'), 'the «G» icon is in the DOM of the button');
    assert.equal(container.querySelectorAll('.provider-or').length, 1);
    const order = container
      .descendants()
      .filter((node) => node.classList?.contains('provider-button') || node.classList?.contains('password-form'))
      .map((node) => (node.classList.contains('provider-button') ? 'button' : 'form'));
    assert.deepEqual(order, ['button', 'form'], 'Google above, email form below');
    if (typeof cleanup === 'function') cleanup();
  } finally {
    dom.restore();
  }
});

test('#/extras/account hides the Google button once there is a session', async () => {
  const dom = installFakeDom();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch'); // no network in the test
  };
  try {
    registerLocale('en', en);
    await storage.set('meta', SESSION_KEY, { access_token: 'AT', refresh_token: 'R', email: 'a@b.c' });
    const { render: renderAccount } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = renderAccount(container, { authSettings: NO_SETTINGS });
    for (let i = 0; i < 10; i += 1) await tick();

    assert.equal(container.dataset.state, 'signed-in');
    assert.equal(container.querySelectorAll('.provider-button').length, 0, 'no Google button with a session');
    assert.equal(container.querySelectorAll('.provider-or').length, 0);
    if (typeof cleanup === 'function') cleanup();
    await storage.remove('meta', SESSION_KEY);
  } finally {
    globalThis.fetch = prevFetch;
    dom.restore();
  }
});

test('#/extras/account draws no password form when the server has Email off (N4)', async () => {
  const dom = installFakeDom();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch'); // no network in the test
  };
  try {
    registerLocale('en', en);
    await storage.remove('meta', SESSION_KEY);
    const { render: renderAccount } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = renderAccount(container, { authSettings: GOOGLE_ONLY });
    for (let i = 0; i < 10; i += 1) await tick();
    assert.equal(container.dataset.state, 'signed-out');
    assert.equal(container.querySelectorAll('form.password-form').length, 0, 'Email off: no password form');
    assert.doesNotMatch(container.textContent, /If you forget your password/);
    assert.equal(container.querySelectorAll('.provider-button').length, 1, 'Google is offered');
    if (typeof cleanup === 'function') cleanup();
  } finally {
    globalThis.fetch = prevFetch;
    dom.restore();
  }
});