/**
 * PWA update plumbing: the app must notice a new build when it opens, when it
 * comes back to the foreground, and when the loaded build no longer matches
 * `version.json` on the server (the phone that kept showing the old menu).
 * Service worker simulated: no browser, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { installFakeDom } from './helpers/fake-dom.mjs';
import { registerLocale } from '../src/i18n.js';
import { installedVersion, serverVersion, checkForUpdate, updateNow, registerServiceWorker } from '../src/pwa.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A navigator whose service worker answers the version message. */
function fakeServiceWorker({ controllerVersion = null, waiting = null } = {}) {
  const listeners = {};
  const messages = [];
  let updates = 0;
  const reg = {
    waiting,
    installing: null,
    addEventListener() {},
    update: async () => { updates += 1; },
  };
  const controller = controllerVersion === null
    ? null
    : {
        postMessage(message) {
          messages.push(message);
          if (message?.type === 'chino:version') {
            // The worker answers on its own message channel, asynchronously.
            setTimeout(() => {
              for (const fn of listeners.message ?? []) fn({ data: { type: 'chino:version', version: controllerVersion } });
            }, 0);
          }
        },
      };
  const serviceWorker = {
    controller,
    register: async () => reg,
    getRegistration: async () => reg,
    addEventListener(type, fn) { (listeners[type] ??= new Set()).add(fn); },
    removeEventListener(type, fn) { listeners[type]?.delete(fn); },
  };
  return { serviceWorker, reg, messages, listeners, updates: () => updates };
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** Install the globals pwa.js reads, plus a document that keeps listeners. */
function harness({ controllerVersion = null, waiting = null, served = 'server-1' } = {}) {
  const dom = installFakeDom();
  const sw = fakeServiceWorker({ controllerVersion, waiting });
  const docListeners = {};
  globalThis.document.addEventListener = (type, fn) => { (docListeners[type] ??= []).push(fn); };
  globalThis.document.visibilityState = 'visible';
  let reloads = 0;
  const real = {
    navigator: globalThis.navigator,
    location: globalThis.location,
    fetch: globalThis.fetch,
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: sw.serviceWorker } });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { protocol: 'https:', pathname: '/', search: '', reload: () => { reloads += 1; } },
  });
  const requested = [];
  globalThis.fetch = async (url, options) => {
    requested.push({ url: String(url), options });
    if (!served) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ version: served }) };
  };
  registerLocale('en', { pwa: { update: 'A new version is ready.', reload: 'Update' } });
  return {
    dom,
    sw,
    docListeners,
    reloads: () => reloads,
    requested,
    fireVisibility(state = 'visible') {
      globalThis.document.visibilityState = state;
      for (const fn of docListeners.visibilitychange ?? []) fn();
    },
    restore() {
      dom.restore();
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real.navigator });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: real.location });
      globalThis.fetch = real.fetch;
    },
  };
}

test('the running build stamp comes from the controlling service worker', async () => {
  const h = harness({ controllerVersion: 'abc123' });
  try {
    assert.equal(await installedVersion(), 'abc123');
    assert.deepEqual(h.sw.messages.at(-1), { type: 'chino:version' });
  } finally {
    h.restore();
  }
});

test('serverVersion reads version.json with cache: no-store and tolerates failure', async () => {
  const h = harness({ served: 'server-9' });
  try {
    assert.equal(await serverVersion(), 'server-9');
    assert.match(h.requested[0].url, /version\.json$/);
    assert.equal(h.requested[0].options.cache, 'no-store');
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    assert.equal(await serverVersion(), null);
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.equal(await serverVersion(), null);
  } finally {
    h.restore();
  }
});

test('it checks for a new build on open and every return to the foreground', async () => {
  const h = harness({ controllerVersion: 'v1', served: 'v1' });
  try {
    registerServiceWorker();
    await tick();
    const afterBoot = h.sw.updates();
    assert.ok(afterBoot >= 1, 'the app checks once when it opens');

    h.fireVisibility('visible');
    await tick();
    assert.equal(h.sw.updates(), afterBoot + 1, 'coming back to the front checks again');

    h.fireVisibility('hidden');
    await tick();
    assert.equal(h.sw.updates(), afterBoot + 1, 'going to the background does not check');
  } finally {
    h.restore();
  }
});

test('a loaded build older than the server forces the update banner', async () => {
  const h = harness({ controllerVersion: 'old11', served: 'new22' });
  try {
    registerServiceWorker();
    await tick(30);
    const banner = globalThis.document.getElementById('sw-update');
    assert.ok(banner, 'no waiting worker yet, but the stamps differ: still warn');
    assert.match(banner.textContent, /A new version is ready/);
    assert.match(banner.textContent, /Update/);
  } finally {
    h.restore();
  }
});

test('the banner button asks the waiting build to take over and reloads once it does', async () => {
  const h = harness({ controllerVersion: 'old11', served: 'new22' });
  const messages = [];
  h.sw.reg.waiting = { postMessage: (message) => messages.push(message) };
  try {
    registerServiceWorker();
    await tick(30);
    const banner = globalThis.document.getElementById('sw-update');
    banner.querySelector('button').click();
    assert.deepEqual(messages, ['SKIP_WAITING'], 'the new worker is told to take over');
    assert.equal(h.reloads(), 0, 'never reload behind the user\'s back');
    // The page reloads only once the new worker controls it.
    for (const fn of h.sw.listeners.controllerchange ?? []) fn();
    assert.equal(h.reloads(), 1);
  } finally {
    h.restore();
  }
});

test('a matching build shows no banner', async () => {
  const h = harness({ controllerVersion: 'same', served: 'same' });
  try {
    const result = await checkForUpdate(h.sw.reg);
    assert.equal(result.stale, false);
    assert.equal(globalThis.document.getElementById('sw-update'), null);
  } finally {
    h.restore();
  }
});

test('updateNow: waiting build → skipWaiting; stale stamp → reload; current → nothing', async () => {
  const pending = harness({ controllerVersion: 'a', served: 'b' });
  const sent = [];
  pending.sw.reg.waiting = { postMessage: (message) => sent.push(message) };
  try {
    const result = await updateNow();
    assert.equal(result.updated, true);
    assert.deepEqual(sent, ['SKIP_WAITING']);
    assert.equal(pending.reloads(), 0, 'activation reloads through controllerchange');
  } finally {
    pending.restore();
  }

  const stale = harness({ controllerVersion: 'a', served: 'b' });
  try {
    const result = await updateNow();
    assert.equal(result.updated, true);
    assert.equal(result.installed, 'a');
    assert.equal(stale.reloads(), 1, 'a different published build reloads to fetch it');
  } finally {
    stale.restore();
  }

  const current = harness({ controllerVersion: 'a', served: 'a' });
  try {
    const result = await updateNow();
    assert.equal(result.updated, false);
    assert.equal(current.reloads(), 0);
  } finally {
    current.restore();
  }
});

test('the build publishes version.json with the service worker stamp', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-version-'));
  try {
    execFileSync(process.execPath, ['scripts/build.mjs'], {
      cwd: ROOT,
      env: { ...process.env, OUT_DIR: out },
      stdio: 'pipe',
    });
    const stamp = JSON.parse(fs.readFileSync(path.join(out, 'version.json'), 'utf8'));
    const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
    const version = sw.match(/const VERSION = '([0-9a-f]{12})'/)?.[1];
    assert.equal(stamp.version, version, 'version.json matches the stamped service worker');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
