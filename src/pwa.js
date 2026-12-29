/** PWA plumbing: service worker registration, update prompt and install prompt. */
import { t } from './i18n.js';
import { h } from './dom.js';

let deferredPrompt = null;

export const INSTALLABLE_EVENT = 'chino:installable';
export const UPDATE_ID = 'sw-update';
const VERSION_MESSAGE = 'chino:version';

/**
 * Build stamp of the worker that controls this page, or null when there is
 * none / it does not answer. The worker knows the `VERSION` the build stamped
 * into it; the page compares it with `version.json` on the server.
 */
export function installedVersion(nav = globalThis.navigator, timeoutMs = 400) {
  const sw = nav?.serviceWorker;
  const worker = sw?.controller;
  if (!worker?.postMessage || !sw.addEventListener) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (version) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sw.removeEventListener?.('message', onMessage);
      resolve(version ?? null);
    };
    const onMessage = (event) => {
      if (event?.data?.type === VERSION_MESSAGE) finish(event.data.version);
    };
    sw.addEventListener('message', onMessage);
    timer = setTimeout(() => finish(null), timeoutMs);
    worker.postMessage({ type: VERSION_MESSAGE });
  });
}

/** Build stamp the server publishes in `./version.json` (never from a cache). */
export async function serverVersion(fetchImpl = globalThis.fetch, url) {
  if (typeof fetchImpl !== 'function') return null;
  const target = url ?? new URL('../version.json', import.meta.url);
  try {
    const response = await fetchImpl(target, { cache: 'no-store' });
    if (!response?.ok) return null;
    const body = await response.json();
    return body?.version ?? null;
  } catch {
    return null;
  }
}

/** The banner is built during boot, before the locale files have loaded: wait
 *  for the text instead of painting raw keys ("pwa.update") on screen. */
function whenTranslated(fn) {
  if (t('pwa.update') !== 'pwa.update') return fn();
  let tries = 0;
  const timer = setInterval(() => {
    if (t('pwa.update') !== 'pwa.update') {
      clearInterval(timer);
      fn();
    } else if (++tries > 100) {
      clearInterval(timer); // 5 s without locale: leave it rather than spin
    }
  }, 50);
  return null;
}

/**
 * Small persistent banner: a new build is downloaded and waiting.
 * Its button asks the waiting worker to take over; the page reloads on
 * `controllerchange`, never behind the user's back (that threw away work in
 * progress, REVIEW-3 I1). Nothing clears local data: progress lives in
 * IndexedDB, not in the HTTP cache.
 */
export function showUpdateBanner(doc = globalThis.document, onUpdate = () => globalThis.location?.reload()) {
  if (!doc?.body || !globalThis.document) return null;
  if (t('pwa.update') === 'pwa.update') return whenTranslated(() => showUpdateBanner(doc, onUpdate));
  if (doc.getElementById?.(UPDATE_ID)) return null;
  const banner = h(
    'div',
    { id: UPDATE_ID, class: 'toast sw-update', role: 'status' },
    h('span', { text: t('pwa.update') }),
    h('button', { type: 'button', text: t('pwa.reload'), onclick: () => onUpdate() }),
  );
  doc.body.append(banner);
  return banner;
}

export function watchInstallPrompt(target = globalThis) {
  target.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    target.dispatchEvent(new Event(INSTALLABLE_EVENT));
  });
  target.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    target.dispatchEvent(new Event(INSTALLABLE_EVENT));
  });
}

export function canInstall() {
  return Boolean(deferredPrompt);
}

/** Returns true when the user accepted the install dialog. */
export async function promptInstall() {
  if (!deferredPrompt) return false;
  const prompt = deferredPrompt;
  deferredPrompt = null;
  prompt.prompt();
  const { outcome } = await prompt.userChoice;
  return outcome === 'accepted';
}

/**
 * Ask the server for a new build (a) and, when this page is provably running
 * an old one (c), show the update prompt even if no worker is waiting yet.
 */
export async function checkForUpdate(registration, options = {}) {
  const update = Promise.resolve(registration?.update?.()).catch(() => null);
  const [installed, served] = await Promise.all([
    options.installed ?? installedVersion(options.navigator ?? globalThis.navigator),
    options.served ?? serverVersion(options.fetchImpl),
  ]);
  await update;
  if (!installed || !served || installed === served) return { installed, served, stale: false };
  // Loaded build != published build: the old shell is still in control, so
  // warn the user instead of waiting for an `updatefound` that may never fire.
  const banner = showUpdateBanner(options.document ?? globalThis.document, options.onUpdate);
  return { installed, served, stale: true, banner };
}

/**
 * «Buscar actualización» (Settings): force an update check and take the new
 * build if there is one. Returns what it found so the screen can say it.
 */
export async function updateNow(options = {}) {
  const sw = globalThis.navigator?.serviceWorker;
  const reload = options.reload ?? (() => globalThis.location?.reload());
  const installed = await installedVersion(options.navigator ?? globalThis.navigator);
  const registration = await Promise.resolve(sw?.getRegistration?.()).catch(() => null);
  await Promise.resolve(registration?.update?.()).catch(() => null);
  const served = await (options.served ?? serverVersion(options.fetchImpl));
  const waiting = registration?.waiting;
  if (waiting?.postMessage) {
    waiting.postMessage('SKIP_WAITING');
    return { updated: true, installed, served, waiting: true };
  }
  if (served && installed && served !== installed) {
    reload();
    return { updated: true, installed, served, waiting: false };
  }
  return { updated: false, installed, served, waiting: false };
}

export function registerServiceWorker(options = {}) {
  if (!('serviceWorker' in navigator)) return null;
  if (!location.protocol.startsWith('http')) return null; // file:// has no SW
  const url = options.url ?? new URL('../sw.js', import.meta.url);
  const doc = options.document ?? globalThis.document;
  const reload = options.reload ?? (() => globalThis.location?.reload());
  const registration = navigator.serviceWorker.register(url, { scope: './' });
  // A downloaded build WAITS instead of taking over mid-session: swapping
  // modules under an open page mixed old and new files and broke screens that
  // had not been visited yet (REVIEW-thermo-cuentas 9). The banner asks the
  // waiting worker to activate, and the page reloads once it controls us.
  // Reloading mid-work threw away what the user had started (REVIEW-3 I1), so it
  // is always the user's click.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let asked = false; // the user pressed «Actualizar»
  let reloaded = false;
  const reloadOnce = () => {
    if (reloaded) return;
    reloaded = true;
    reload();
  };
  let reg = null;
  const applyUpdate = () => {
    asked = true;
    const takeOver = () => {
      if (reg?.waiting?.postMessage) reg.waiting.postMessage('SKIP_WAITING');
      else reloadOnce();
    };
    if (reg?.waiting?.postMessage) {
      takeOver();
      return;
    }
    // The server says there is a new build but no worker is waiting yet: check
    // again so it installs, then reload (the new worker activates after).
    Promise.resolve(reg?.update?.()).then(takeOver, () => reloadOnce());
  };
  const offer = (target) => {
    if (!target?.waiting) return;
    showUpdateBanner(doc, applyUpdate);
  };
  Promise.resolve(registration)
    .then((value) => {
      reg = value;
      offer(reg);
      reg?.addEventListener?.('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener?.('statechange', () => {
          if (worker.state === 'installed') offer(reg);
        });
      });
      // (a) check on every return to the foreground: an app left open for days
      // kept serving the old shell because nothing asked the server again.
      doc?.addEventListener?.('visibilitychange', () => {
        if (doc.visibilityState === 'visible') checkForUpdate(reg, { onUpdate: applyUpdate, document: doc });
      });
      // (a)+(c) and once right now, after boot.
      checkForUpdate(reg, { onUpdate: applyUpdate, document: doc });
    })
    .catch((err) => console.warn('service worker registration failed', err));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController || asked) reloadOnce();
  });
  return registration;
}
