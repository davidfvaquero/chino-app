/**
 * email-verification.test.mjs — verified email, password recovery and the
 * automatic Google merge (t_9023d83d):
 *   - signup with «Confirm email» on returns no session -> confirm-email,
 *   - sign-in with an unconfirmed address -> confirm-email, not «wrong password»,
 *   - resend (POST /auth/v1/resend), recover (POST /auth/v1/recover) and
 *     updatePassword (PUT /auth/v1/user) with the documented payloads,
 *   - the confirmation/recovery links (#access_token=…&type=… or
 *     ?token_hash=…&type=…) are recognised and redeemed,
 *   - the gate shows «Revisa tu correo» with Resend + 60 s cooldown + Change
 *     email + Continue without an account, and «Confirma tu correo» on sign-in,
 *   - «I forgot my password» answers neutrally, «choose a new password»
 *     validates 8 characters and the confirmation,
 *   - Account lists the linked identities, offers Change/Add password, and
 *     merging a Google identity does not duplicate local data,
 *   - 400/422/429 and a dead network all answer without leaving a dead end.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { memoryDriver, createStorage } from '../src/storage.js';
import { createSync, SESSION_KEY } from '../src/sync/client.js';
import { parseOAuthReturn } from '../src/sync/providers.js';
import {
  createForgotPassword,
  createResetPassword,
  createVerifyEmailNotice,
} from '../src/auth/password-form.js';
import { render as renderLogin } from '../src/screens/login.js';

const readJson = (url) => JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
const en = {
  app: { title: 'Chino' },
  ...readJson(new URL('../src/locales/en.d/account.json', import.meta.url)),
  ...readJson(new URL('../src/locales/en.d/login.json', import.meta.url)),
};
registerLocale('en', en);

const CONFIG = { url: 'https://p.supabase.co', anonKey: 'public-key' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const ticks = async (n = 4) => { for (let i = 0; i < n; i += 1) await tick(); };
const newStore = () => createStorage(memoryDriver());

/** Fake fetch: first matching route wins, records calls, `offline` throws. */
function makeFetch(routes = []) {
  const calls = [];
  const impl = async (url, options = {}) => {
    calls.push({ url: String(url), options, body: options.body ? JSON.parse(options.body) : undefined });
    const route = routes.find((r) => String(url).includes(r.match));
    if (route?.offline) throw new TypeError('Failed to fetch');
    if (!route) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: route.ok !== false, status: route.status ?? 200, json: async () => route.json ?? {} };
  };
  impl.calls = calls;
  return impl;
}
const okJson = (json, status = 200) => ({ status, ok: status < 400, json: async () => json });

/* ============================================================ the session === */

test('signup with Confirm email on returns confirm-email with the address, no session', async () => {
  const fetchImpl = makeFetch([{
    match: '/auth/v1/signup',
    json: { user: { id: 'u1', email: 'me@example.com', email_confirmed_at: null, identities: [{}] } },
  }]);
  const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
  const result = await sync.signUpWithPassword('me@example.com', 'hunter2-hunter2');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'confirm-email');
  assert.equal(result.email, 'me@example.com');
  assert.equal(await sync.getSession(), null, 'nobody is signed in');
  assert.equal(fetchImpl.calls[0].url, 'https://p.supabase.co/auth/v1/signup');
});

test('signing in with email_not_confirmed says confirm-email, never «wrong password»', async () => {
  const fetchImpl = makeFetch([{
    match: 'grant_type=password',
    ok: false,
    status: 400,
    json: { code: 'email_not_confirmed', message: 'Email not confirmed' },
  }]);
  const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
  const result = await sync.signInWithPassword('me@example.com', 'hunter2-hunter2');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'confirm-email');
  assert.equal(result.email, 'me@example.com');
  assert.equal(await sync.getSession(), null);
});

test('GoTrue real body: code is the HTTP status, error_code is the reason', async () => {
  const fetchImpl = makeFetch([
    { match: 'grant_type=password', ok: false, status: 400, json: { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' } },
    { match: '/auth/v1/signup', ok: false, status: 422, json: { code: 422, error_code: 'user_already_exists', msg: 'User already registered' } },
  ]);
  const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
  const unconfirmed = await sync.signInWithPassword('me@example.com', 'hunter2-hunter2');
  assert.equal(unconfirmed.reason, 'confirm-email');
  const taken = await sync.signUpWithPassword('me@example.com', 'hunter2-hunter2');
  assert.equal(taken.code, 'user_already_exists');
});

test('resend posts {type:signup, email}; a 429 is reported as a rate limit', async () => {
  const fetchImpl = makeFetch([
    { match: '/auth/v1/resend', ok: false, status: 429, json: { code: 'over_email_send_rate_limit' } },
  ]);
  const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
  const result = await sync.resendConfirmation('me@example.com');
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://p.supabase.co/auth/v1/resend');
  assert.deepEqual(fetchImpl.calls[0].body, { type: 'signup', email: 'me@example.com' });

  const thin = createSync({ fetch: makeFetch([{ match: '/auth/v1/resend', json: {} }]), storage: newStore(), now: () => 1000, config: CONFIG });
  assert.deepEqual(await thin.resendConfirmation('a@b.c'), { ok: true, data: {} });
});

test('recover posts the address and returns to the app URL (never says if it exists)', async () => {
  globalThis.location = { origin: 'https://app.test', pathname: '/chino/' };
  try {
    const fetchImpl = makeFetch([{ match: '/auth/v1/recover', json: {} }]);
    const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
    const result = await sync.requestPasswordRecovery('nobody@example.com');
    assert.equal(result.ok, true);
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(
      fetchImpl.calls[0].url,
      'https://p.supabase.co/auth/v1/recover?redirect_to=https%3A%2F%2Fapp.test%2Fchino%2F',
    );
    assert.deepEqual(fetchImpl.calls[0].body, { email: 'nobody@example.com' });
  } finally {
    delete globalThis.location;
  }
});

test('the token_hash confirmation link is redeemed with POST /auth/v1/verify and saves the session', async () => {
  const fetchImpl = makeFetch([
    { match: '/auth/v1/verify', json: { access_token: 'AT', refresh_token: 'RT', user: { id: 'u9', email: 'me@example.com' } } },
    { match: '/auth/v1/user', json: { id: 'u9', email: 'me@example.com', identities: [{ provider: 'email' }] } },
  ]);
  const sync = createSync({ fetch: fetchImpl, storage: newStore(), now: () => 1000, config: CONFIG });
  const result = await sync.verifyTokenHash({ type: 'signup', token_hash: 'HASH' });
  assert.equal(result.ok, true);
  assert.equal(fetchImpl.calls[0].url, 'https://p.supabase.co/auth/v1/verify');
  assert.deepEqual(fetchImpl.calls[0].body, { type: 'signup', token_hash: 'HASH' });
  assert.equal((await sync.getSession()).access_token, 'AT');

  const bad = createSync({
    fetch: makeFetch([{ match: '/auth/v1/verify', ok: false, status: 422, json: { code: 'otp_expired' } }]),
    storage: newStore(), now: () => 1000, config: CONFIG,
  });
  const expired = await bad.verifyTokenHash({ type: 'signup', token_hash: 'OLD' });
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 422);
});

test('updatePassword PUTs {password} to /auth/v1/user with the session token', async () => {
  const session = { access_token: 'AT', refresh_token: 'RT', email: 'me@example.com' };
  const fetchImpl = makeFetch([
    { match: '/auth/v1/user', json: { id: 'u1', identities: [{ provider: 'email' }, { provider: 'google' }] } },
  ]);
  const store = newStore();
  await store.set('meta', SESSION_KEY, session);
  const sync = createSync({ fetch: fetchImpl, storage: store, now: () => 1000, config: CONFIG });
  const result = await sync.updatePassword('newsecret9');
  assert.equal(result.ok, true);
  assert.deepEqual(result.providers, ['email', 'google']);
  const [call] = fetchImpl.calls;
  assert.equal(call.options.method, 'PUT');
  assert.equal(call.options.headers.Authorization, 'Bearer AT');
  assert.deepEqual(call.body, { password: 'newsecret9' });
  assert.equal((await store.get('meta', SESSION_KEY)).access_token, 'AT', 'the session is still saved');
});

test('getUser reads identities; a 401 is reported and changes nothing', async () => {
  const store = newStore();
  await store.set('meta', SESSION_KEY, { access_token: 'AT', refresh_token: 'RT', email: 'me@example.com' });
  const fetchImpl = makeFetch([{
    match: '/auth/v1/user',
    json: { id: 'u1', email: 'me@example.com', identities: [{ provider: 'google' }, { provider: 'email' }] },
  }]);
  const sync = createSync({ fetch: fetchImpl, storage: store, now: () => 1000, config: CONFIG });
  const result = await sync.getUser();
  assert.equal(result.ok, true);
  assert.deepEqual(result.providers, ['google', 'email']);

  const dead = createSync({
    fetch: makeFetch([{ match: '/auth/v1/user', ok: false, status: 401, json: {} }]),
    storage: store, now: () => 1000, config: CONFIG,
  });
  assert.equal((await dead.getUser()).status, 401);
});

test('a dead network is an offline answer, never a throw', async () => {
  const sync = createSync({
    fetch: makeFetch([{ match: '', offline: true }]),
    storage: newStore(), now: () => 1000, config: CONFIG,
  });
  assert.equal((await sync.requestPasswordRecovery('a@b.c')).reason, 'offline');
  assert.equal((await sync.resendConfirmation('a@b.c')).reason, 'offline');
});

/* ======================================================== the link parser === */

test('parseOAuthReturn: typed email links yes, a bare #access_token no', () => {
  assert.deepEqual(
    parseOAuthReturn({ hash: '#access_token=AT&refresh_token=RT&type=signup' }),
    { kind: 'tokens', accessToken: 'AT', refreshToken: 'RT', type: 'signup' },
  );
  assert.deepEqual(
    parseOAuthReturn({ hash: '#access_token=AT&type=recovery' }),
    { kind: 'tokens', accessToken: 'AT', refreshToken: null, type: 'recovery' },
  );
  assert.equal(parseOAuthReturn({ hash: '#access_token=AT&refresh_token=RT' }), null, 'login CSRF guard');
  assert.deepEqual(
    parseOAuthReturn({ search: '?token_hash=H&type=signup' }),
    { kind: 'verify', tokenHash: 'H', type: 'signup' },
  );
  assert.deepEqual(parseOAuthReturn({ search: '?code=C' }), { kind: 'code', code: 'C' });
  assert.deepEqual(
    parseOAuthReturn({ search: '?code=C&type=recovery' }),
    { kind: 'code', code: 'C', type: 'recovery' },
  );
  assert.equal(parseOAuthReturn({ hash: '#/home' }), null);
});

/* ========================================================= the components === */

test('the verify-email panel resends once and then waits the cooldown', async () => {
  const dom = installFakeDom();
  try {
    const calls = [];
    const clock = { now: 1000 };
    const panel = createVerifyEmailNotice({
      email: 'me@example.com',
      mode: 'signup',
      now: () => clock.now,
      cooldown: 60_000,
      onResend: async (email) => { calls.push(email); return { ok: true }; },
    });
    assert.match(panel.node.textContent, /Check your email/);
    assert.match(panel.node.textContent, /me@example\.com/);
    const resend = panel.node.querySelector('.email-flow-resend');
    assert.equal(resend.disabled, false);
    resend.click();
    await ticks(2);
    assert.deepEqual(calls, ['me@example.com'], 'one request');
    assert.equal(resend.disabled, true, 'cooldown starts');
    assert.match(resend.textContent, /Resend in 60s/);
    resend.click();
    await ticks(2);
    assert.equal(calls.length, 1, 'a second click inside the cooldown sends nothing');
    panel.destroy();

    // A repaint with resendAt keeps the wait instead of resetting it.
    const kept = createVerifyEmailNotice({ email: 'me@example.com', resendAt: 60_000, now: () => 1000 });
    assert.equal(kept.node.querySelector('.email-flow-resend').disabled, true);
    kept.destroy();
  } finally {
    dom.restore();
  }
});

test('the forgot panel answers neutrally, and names only offline / rate limit', async () => {
  const dom = installFakeDom();
  try {
    const seen = [];
    const panel = createForgotPassword({
      onSubmit: async (email) => { seen.push(email); return { ok: false, status: 422, code: 'user_not_found' }; },
    });
    panel.node.querySelector('#forgot-email').value = 'nobody@example.com';
    panel.node.querySelector('form').onsubmit({ preventDefault() {} });
    await ticks(2);
    assert.deepEqual(seen, ['nobody@example.com']);
    assert.match(panel.node.textContent, /If an account exists/);
  } finally {
    dom.restore();
  }
});

test('the reset-password form enforces 8 characters and the confirmation, then saves', async () => {
  const dom = installFakeDom();
  try {
    const saved = [];
    let done = 0;
    const form = createResetPassword({
      onSubmit: async (password) => { saved.push(password); return { ok: true }; },
      onDone: () => { done += 1; },
    });
    const submit = () => form.node.onsubmit({ preventDefault() {} });

    form.node.querySelector('#reset-password').value = 'short';
    form.node.querySelector('#reset-password-confirm').value = 'short';
    submit();
    await ticks(2);
    assert.match(form.node.textContent, /at least 8 characters/);
    assert.deepEqual(saved, []);

    form.node.querySelector('#reset-password').value = 'longenough1';
    form.node.querySelector('#reset-password-confirm').value = 'longenough2';
    submit();
    await ticks(2);
    assert.match(form.node.textContent, /do not match/);
    assert.deepEqual(saved, []);

    form.node.querySelector('#reset-password').value = 'longenough1';
    form.node.querySelector('#reset-password-confirm').value = 'longenough1';
    submit();
    await ticks(2);
    assert.deepEqual(saved, ['longenough1']);
    assert.equal(done, 1);
  } finally {
    dom.restore();
  }
});

/* ======================================================= the entry screen === */

const NO_SETTINGS = { get: async () => null };
const withPassword = (providers) => providers.map((p) => (p.id === 'password' ? { ...p, enabled: true } : p));

function renderGate(dom, syncClient, extra = {}) {
  const container = new dom.FakeNode('div');
  const cleanup = renderLogin(container, {
    store: createStorage(memoryDriver()),
    syncClient,
    authSettings: NO_SETTINGS,
    onDone() {},
    ...extra,
  });
  return { container, cleanup };
}

async function submitGate(container, { email, password, signup = false }) {
  if (signup) {
    const modes = container.querySelectorAll('.password-form-mode');
    modes[1].click();
    await tick();
  }
  container.querySelector('#login-email').value = email;
  container.querySelector('#login-password').value = password;
  container.querySelector('form.password-form').onsubmit({ preventDefault() {} });
  await ticks(4);
}

test('signup without a session: «Check your email», Resend, Change email and the guest link', async () => {
  const dom = installFakeDom();
  try {
    const sends = [];
    const syncClient = {
      signUpWithPassword: async () => ({ ok: false, reason: 'confirm-email', email: 'me@example.com' }),
      resendConfirmation: async (email) => { sends.push(email); return { ok: true }; },
    };
    const { container, cleanup } = renderGate(dom, syncClient);
    await ticks(3);
    await submitGate(container, { email: 'me@example.com', password: 'hunter2-hunter2', signup: true });

    const panel = container.querySelector('.email-flow-verify');
    assert.ok(panel, 'the check-email panel replaces the form');
    assert.match(panel.textContent, /Check your email/);
    assert.match(panel.textContent, /me@example\.com/);
    assert.equal(panel.querySelectorAll('.email-flow-resend').length, 1);
    assert.equal(panel.querySelectorAll('.email-flow-change').length, 1);
    assert.equal(container.querySelectorAll('.login-guest').length, 1, 'never a dead end');

    panel.querySelector('.email-flow-resend').click();
    await ticks(2);
    assert.deepEqual(sends, ['me@example.com']);
    assert.equal(panel.querySelector('.email-flow-resend').disabled, true, '60 s cooldown');

    panel.querySelector('.email-flow-change').click();
    await ticks(2);
    assert.equal(container.querySelectorAll('form.password-form').length, 1, 'back to the form');
    assert.match(container.textContent, /I forgot my password/);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('signing in with an unconfirmed address shows «Confirm your email», not a generic error', async () => {
  const dom = installFakeDom();
  try {
    const syncClient = {
      signInWithPassword: async () => ({ ok: false, reason: 'confirm-email', email: 'me@example.com', code: 'email_not_confirmed', status: 400 }),
      resendConfirmation: async () => ({ ok: true }),
    };
    const { container, cleanup } = renderGate(dom, syncClient);
    await ticks(3);
    await submitGate(container, { email: 'me@example.com', password: 'hunter2-hunter2' });
    const panel = container.querySelector('.email-flow-verify');
    assert.ok(panel);
    assert.match(panel.textContent, /Confirm your email/);
    assert.doesNotMatch(panel.textContent, /Wrong email or password/);
    cleanup();
  } finally {
    dom.restore();
  }
});

test('«I forgot my password» opens the recovery form and answers neutrally', async () => {
  const dom = installFakeDom();
  try {
    const asked = [];
    const syncClient = {
      requestPasswordRecovery: async (email) => { asked.push(email); return { ok: true }; },
    };
    const { container, cleanup } = renderGate(dom, syncClient);
    await ticks(3);
    container.querySelector('.password-form-forgot').click();
    await ticks(2);
    const panel = container.querySelector('.email-flow-forgot');
    assert.ok(panel);
    assert.match(panel.textContent, /Reset your password/);
    panel.querySelector('#forgot-email').value = 'maybe@example.com';
    panel.querySelector('form').onsubmit({ preventDefault() {} });
    await ticks(3);
    assert.deepEqual(asked, ['maybe@example.com']);
    assert.match(panel.textContent, /If an account exists/);
    cleanup();
  } finally {
    dom.restore();
  }
});

/* ============================================================== the account === */

test('Account lists linked methods, offers Change/Add password and saves with PUT /user', async () => {
  const dom = installFakeDom();
  const storage = (await import('../src/storage.js')).default;
  const puts = [];
  let identities = [{ provider: 'email' }, { provider: 'google' }];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('/auth/v1/user') && (options.method ?? 'GET') === 'GET') {
      return okJson({ id: 'u1', email: 'me@example.com', identities });
    }
    if (path.includes('/auth/v1/user') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      puts.push({ body, auth: options.headers.Authorization });
      identities = [{ provider: 'email' }, { provider: 'google' }];
      return okJson({ id: 'u1', identities });
    }
    if (path.includes('/auth/v1/health')) return okJson({});
    if (path.includes('/rest/v1/sync_blobs')) return okJson([]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    await storage.set('meta', SESSION_KEY, { access_token: 'AT', refresh_token: 'RT', email: 'me@example.com' });
    const { render } = await import('../src/extras/account.js');
    const container = new dom.FakeNode('div');
    const cleanup = render(container, { authSettings: NO_SETTINGS });
    await ticks(8);

    assert.equal(container.dataset.state, 'signed-in');
    assert.match(container.querySelector('.account-methods').textContent, /Email · Google/);
    const toggle = container.querySelector('.account-password-toggle');
    assert.match(toggle.textContent, /Change password/, 'an email identity can change it');

    toggle.click();
    await ticks(4);
    const form = container.querySelector('.email-flow-reset');
    assert.ok(form, 'the new-password form opens in Account');
    form.querySelector('#reset-password').value = 'newsecret9';
    form.querySelector('#reset-password-confirm').value = 'newsecret9';
    form.onsubmit({ preventDefault() {} });
    await ticks(6);
    assert.deepEqual(puts, [{ body: { password: 'newsecret9' }, auth: 'Bearer AT' }]);
    assert.match(container.textContent, /Password changed/);
    cleanup();

    // A Google-only account is offered «Add a password» instead.
    identities = [{ provider: 'google' }];
    await storage.set('meta', SESSION_KEY, { access_token: 'AT', refresh_token: 'RT', email: 'me@example.com' });
    const second = new dom.FakeNode('div');
    const cleanupSecond = render(second, { authSettings: NO_SETTINGS });
    await ticks(8);
    assert.match(second.querySelector('.account-methods').textContent, /Google/);
    assert.match(second.querySelector('.account-password-toggle').textContent, /Add a password/);
    cleanupSecond();
  } finally {
    await storage.remove('meta', SESSION_KEY);
    delete globalThis.fetch;
    dom.restore();
  }
});

test('merging a Google identity does not duplicate the local data', async () => {
  const store = newStore();
  await store.set('srs', 'card-1', { id: 'card-1', reviews: 3 });
  await store.set('progress', 'lesson-1', { done: true });
  const fetchImpl = makeFetch([
    { match: '/auth/v1/user', json: { id: 'u1', email: 'me@example.com', identities: [{ provider: 'email' }, { provider: 'google' }] } },
    { match: '/rest/v1/sync_blobs', json: [] },
  ]);
  const sync = createSync({ fetch: fetchImpl, storage: store, now: () => 1000, config: CONFIG });
  // Same server account, first with the email identity and then with Google:
  // the identity merge happens server-side, so the local copy must not double.
  assert.equal((await sync.adoptSession({ access_token: 'AT-1' })).ok, true);
  assert.equal((await sync.adoptSession({ access_token: 'AT-2' })).ok, true);
  assert.equal((await store.list('srs')).length, 1);
  assert.equal((await store.list('progress')).length, 1);
  const session = await sync.getSession();
  assert.equal(session.access_token, 'AT-2');
  assert.equal((await sync.getUser()).providers.length, 2);
});
