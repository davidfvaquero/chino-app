/**
 * review-thermo-cuentas.test.mjs — behavior checks for the round-2 fixes of
 * docs/REVIEW-thermo-cuentas.md that live outside the sync engine:
 *   9. a new build waits for the Reload button; it never swaps modules alone.
 *  10. restoring a backup with a session open says so before touching anything.
 *
 * Run: node --test tests/review-thermo-cuentas.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Loads sw.js against fake `caches`/`self` and returns its listeners. */
function loadSw() {
  const src = readFileSync(`${ROOT}sw.js`, 'utf8').replace("const VERSION = 'dev';", "const VERSION = 'test';");
  const listeners = {};
  const calls = [];
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'http://localhost' },
    skipWaiting: () => calls.push('skipWaiting'),
    clients: { claim: async () => calls.push('claim') },
  };
  const caches = {
    open: async () => ({ add: async () => {}, put: async () => {} }),
    match: async () => null,
    keys: async () => [],
    delete: async () => true,
  };
  const fetchStub = async () => ({ ok: true, clone() { return this; } });
  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', 'Response', 'URL', 'Request', src)(
    self, caches, fetchStub, { error: () => ({}) }, URL, class { constructor(url) { this.url = String(url); } },
  );
  return { listeners, calls };
}

test('9: installing a new build does not take over; only the Reload message does', async () => {
  const { listeners, calls } = loadSw();
  await listeners.install({ waitUntil: (promise) => promise });
  assert.deepEqual(calls.filter((call) => call === 'skipWaiting'), [], 'install never calls skipWaiting');

  await listeners.message({ data: 'SKIP_WAITING' });
  assert.deepEqual(calls.filter((call) => call === 'skipWaiting'), ['skipWaiting'], 'the Reload button activates it');

  await listeners.message({ data: 'something-else' });
  assert.equal(calls.filter((call) => call === 'skipWaiting').length, 1, 'other messages are ignored');
});

test('10: the restore screen warns that a session mixes the file with the server', async () => {
  const { installFakeDom } = await import('./helpers/fake-dom.mjs');
  const { registerLocale } = await import('../src/i18n.js');
  const { restoreWarningNeeded, render } = await import('../src/extras/backup.js');
  const storage = (await import('../src/storage.js')).default;

  const readJson = (name) => JSON.parse(readFileSync(new URL(`../src/locales/en.d/${name}.json`, import.meta.url), 'utf8'));
  const dom = installFakeDom();
  try {
    registerLocale('en', { app: { title: 'Chino' }, backupScreen: readJson('backup').backupScreen });
    assert.equal(await restoreWarningNeeded({ getSession: async () => null }), false);
    assert.equal(await restoreWarningNeeded({ getSession: async () => ({ access_token: 'T' }) }), true);

    await storage.set('meta', 'syncSession', { access_token: 'T', email: 'a@b.c' });
    const container = globalThis.document.createElement('main');
    globalThis.document.body.append(container);
    render(container, {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    const warning = container.querySelector('.backup-sync-warning');
    assert.ok(warning, 'the warning exists');
    assert.equal(warning.hidden, false, 'and it is visible while signed in');

    await storage.remove('meta', 'syncSession');
    const clean = globalThis.document.createElement('main');
    globalThis.document.body.append(clean);
    render(clean, {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(clean.querySelector('.backup-sync-warning').hidden, true, 'no warning without a session');
  } finally {
    dom.restore();
  }
});

test('11: the saved session has one owner and the gate does not judge it', () => {
  const read = (file) => readFileSync(`${ROOT}${file}`, 'utf8');
  for (const file of ['src/sync/client.js', 'src/screens/login.js', 'src/extras/account.js', 'src/main.js', 'src/sync/transport.js']) {
    assert.equal(
      /['"]meta['"],\s*SESSION_KEY/.test(read(file)),
      false,
      `${file} must not read or write the session key itself`,
    );
  }
  assert.match(read('src/auth/session.js'), /['"]meta['"], SESSION_KEY/, 'session.js owns it');
  assert.match(read('src/screens/login.js'), /syncClient\.live\(/, 'the gate asks session.live()');
});
