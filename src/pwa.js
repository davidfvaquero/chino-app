/** PWA plumbing: service worker registration, update banner and install prompt. */
import { t } from './i18n.js';
import { h } from './dom.js';

let deferredPrompt = null;

export const INSTALLABLE_EVENT = 'chino:installable';
export const UPDATE_ID = 'sw-update';

/**
 * Small persistent banner: a new build is already downloaded and waiting.
 * Reloading swaps it in; doing it behind the user's back could throw away what
 * they were doing (REVIEW-3 I1).
 */
export function showUpdateBanner(doc = globalThis.document, reload = () => globalThis.location?.reload()) {
  if (!doc?.body || !globalThis.document || doc.getElementById?.(UPDATE_ID)) return null;
  const banner = h(
    'div',
    { id: UPDATE_ID, class: 'toast sw-update', role: 'status' },
    h('span', { text: t('pwa.update') }),
    h('button', { type: 'button', text: t('pwa.reload'), onclick: () => reload() }),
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

export function registerServiceWorker(options = {}) {
  if (!('serviceWorker' in navigator)) return null;
  if (!location.protocol.startsWith('http')) return null; // file:// has no SW
  const url = options.url ?? new URL('../sw.js', import.meta.url);
  const registration = navigator.serviceWorker.register(url, { scope: './' });
  // A downloaded build WAITS instead of taking over mid-session: swapping
  // modules under an open page mixed old and new files and broke screens that
  // had not been visited yet (REVIEW-thermo-cuentas 9). The banner asks the
  // waiting worker to activate, and the page reloads once it controls us.
  // Reloading mid-work threw away what the user had started (REVIEW-3 I1), so it
  // is always the user's click.
  const hadController = Boolean(navigator.serviceWorker.controller);
  const offer = (reg) => {
    if (!reg?.waiting) return;
    showUpdateBanner(globalThis.document, () => reg.waiting?.postMessage('SKIP_WAITING'));
  };
  Promise.resolve(registration)
    .then((reg) => {
      offer(reg);
      reg?.addEventListener?.('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener?.('statechange', () => {
          if (worker.state === 'installed') offer(reg);
        });
      });
    })
    .catch((err) => console.warn('service worker registration failed', err));
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) globalThis.location?.reload(); }, { once: true });
  return registration;
}
