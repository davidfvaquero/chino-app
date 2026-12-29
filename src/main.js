/**
 * App shell bootstrap: loads locales, picks the saved language, wires the
 * bottom tab bar and hands control to the hash router.
 *
 * Screen contract for other tasks: create src/screens/<name>.js exporting
 *   export const titleKey = 'screens.<name>.title';
 *   export function render(container, ctx) { ... }
 * and register it in SCREENS below + in NAV if it belongs in the tab bar.
 */
import {
  t,
  DEFAULT_LOCALE,
  setLocale,
  getLocale,
  hasLocale,
  availableLocales,
  loadAvailableLocales,
  subscribe,
} from './i18n.js';
import storage from './storage.js';
import { retireLegacySecrets } from './secrets.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { createRouter, navigate } from './router.js';
import { notice } from './notice.js';
import { registerServiceWorker, watchInstallPrompt } from './pwa.js';
import { attach as attachStats } from './stats.js';
import { applySettings } from './settings.js';
import { requestPersistentStorage } from './backup.js';
import { isConfigured } from './sync/config.js';
import { sync } from './sync/client.js';
import { parseOAuthReturn, cleanOAuthUrl, takeOAuthReturn, takeVerifier } from './sync/providers.js';
import './gamification-wire.js';
import * as login from './screens/login.js';
import * as home from './screens/home.js';
import * as dictionary from './screens/dictionary.js';
import * as review from './screens/review.js';
import * as learn from './screens/learn.js';
import * as read from './screens/read.js';
import * as extras from './screens/extras.js';

const SCREENS = { home, dictionary, review, learn, read, extras };
const NAV = [
  { route: 'home', label: 'home', icon: 'home' },
  { route: 'dictionary', label: 'dictionary', icon: 'search' },
  { route: 'review', label: 'review', icon: 'repeat' },
  { route: 'learn', label: 'learn', icon: 'learn' },
  { route: 'read', label: 'read', icon: 'book' },
  { route: 'extras', label: 'more', icon: 'user' },
];
const FALLBACK_ROUTE = 'home';
const HOME_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/></svg>';

const el = {
  header: document.getElementById('app-header'),
  screen: document.getElementById('screen'),
  nav: document.getElementById('app-nav'),
};

let router = null;
let appStarted = false;

function pickLocale(saved) {
  if (saved && hasLocale(saved)) return saved;
  const preferred = (globalThis.navigator?.languages ?? []).concat(
    globalThis.navigator?.language ?? [],
  );
  for (const tag of preferred) {
    const code = String(tag).toLowerCase().split('-')[0];
    if (hasLocale(code)) return code;
  }
  return hasLocale(DEFAULT_LOCALE) ? DEFAULT_LOCALE : availableLocales()[0] ?? DEFAULT_LOCALE;
}

function renderChrome(route = router?.current()) {
  const screen = (route && SCREENS[route.name]) || SCREENS[FALLBACK_ROUTE];
  const active = route?.name ?? FALLBACK_ROUTE;

  el.header.textContent = t(screen.titleKey);
  el.nav.setAttribute('aria-label', t('nav.label'));
  el.nav.style.gridTemplateColumns = `repeat(${NAV.length}, 1fr)`; // styles.css hard-codes 6 columns
  el.nav.replaceChildren(
    ...NAV.map((item) => {
      const label = h('span', { class: 'tab-label', text: t(`nav.${item.label}`) });
      return h(
        'button',
        {
          type: 'button',
          class: 'tab',
          'data-route': item.route,
          'aria-current': active === item.route ? 'page' : 'false',
          html: item.icon === 'home' ? HOME_ICON : icon(item.icon), // trusted local SVG markup
          onclick: () => navigate(item.route),
        },
        label,
      );
    }),
  );

  // The tab/bookmark title names the screen, in the app language.
  const screenTitle = t(screen.titleKey);
  document.title = screenTitle ? `${screenTitle} · ${t('app.title')}` : t('app.title');
  document.documentElement.lang = getLocale();
}

/** Mounts the entry gate (full screen, no tab bar); `onDone` opens the app. */
function showLogin() {
  document.body.dataset.auth = 'on';
  const cleanup = login.render(el.screen, {
    onDone: () => {
      if (typeof cleanup === 'function') cleanup(); // stop repainting the gate
      delete document.body.dataset.auth;
      startApp().catch((err) => console.error('start after login failed', err));
    },
  });
  document.documentElement.dataset.ready = 'true';
}

/** Recovery return: choose the new password, then open the app. */
function showResetPassword() {
  document.body.dataset.auth = 'on';
  login.renderResetPassword(el.screen, {
    onDone: () => {
      delete document.body.dataset.auth;
      startApp().catch((err) => console.error('start after recovery failed', err));
    },
  });
  document.documentElement.dataset.ready = 'true';
}

async function startApp() {
  appStarted = true;
  if (!router) {
    router = createRouter({
      container: el.screen,
      screens: SCREENS,
      fallback: FALLBACK_ROUTE,
      onRoute: (route) => {
        renderChrome(route);
        if (route.unknown) notice('errors.routeMissing', { screen: route.unknown });
      },
    });
  }
  renderChrome();
  await router.start();
  document.documentElement.dataset.ready = 'true';
  const session = await sync.getSession();
  if (isConfigured() && session?.access_token) {
    sync.attach();
    sync.syncNow().catch(() => {});
  }
}

async function boot() {
  // Register before the gate decision: a new build must be picked up even when
  // the entry screen is the first thing shown (otherwise it stuck until the
  // user got past it).
  registerServiceWorker();
  await loadAvailableLocales();
  setLocale(pickLocale(await storage.get('settings', 'locale')));

  subscribe(() => {
    if (!appStarted) return; // the entry screen repaints itself
    renderChrome();
    router.render();
  });

  watchInstallPrompt();
  applySettings();
  attachStats();
  // Progress lives only in this browser (docs/REVIEW-app-chino.md C2): ask the
  // browser to keep it instead of evicting it under disk pressure. Not awaited:
  // the answer never blocks the first render, and Settings shows it.
  requestPersistentStorage().catch(() => {});
  // The legacy OpenRouter key and conversation history may still live in
  // `settings`; move them to `meta` and tombstone their server rows before sync
  // can see (and re-write) them, so a pull cannot bring the history back.
  await retireLegacySecrets(storage, sync);
  // I1: a leftover queue from a signed-out device can never be sent; drop it
  // on boot (with a session it is kept and pushed as usual).
  if (isConfigured()) await sync.pruneQueue().catch(() => {});

  // An auth return is consumed BEFORE router.start: OAuth (`?code=` after
  // PKCE, or a provider error) and the Supabase email links
  // (`#access_token=...&type=signup|recovery` or `?token_hash=...&type=...`).
  // The URL is cleaned FIRST, before any await: the token used to sit in the
  // address bar while the session was validated (REVIEW-thermo-cuentas 5). A
  // bare `#access_token=` without `type` is still ignored (login CSRF); the
  // parser only reports, this is where the decision is made.
  const returned = parseOAuthReturn({ hash: location.hash, search: location.search });
  if (returned) {
    const verifier = takeVerifier();
    globalThis.history?.replaceState(null, '', cleanOAuthUrl(location.pathname, takeOAuthReturn()));
    let result = null;
    if (returned.kind === 'tokens') {
      result = await sync.adoptSession({
        access_token: returned.accessToken,
        refresh_token: returned.refreshToken,
      });
    } else if (returned.kind === 'verify') {
      result = typeof sync.verifyTokenHash === 'function'
        ? await sync.verifyTokenHash({ type: returned.type, token_hash: returned.tokenHash })
        : { ok: false };
    } else if (returned.kind === 'code') {
      result = verifier ? await sync.exchangeOAuthCode(returned.code, verifier) : { ok: false };
    }
    if (returned.kind === 'error' || (result && !result.ok)) {
      notice(returned.kind === 'verify' ? 'account.emailLinkFailed' : 'account.oauthFailed');
    } else if (result?.ok) {
      if (returned.type === 'recovery') {
        // The recovery link already signed the user in: ask for the new
        // password before opening the app.
        showResetPassword();
        return;
      }
      // Only the email links are a confirmation; a Google OAuth return just
      // opens the app as before.
      if (returned.kind === 'tokens' || returned.kind === 'verify') notice('account.emailConfirmed');
    }
  }

  // Sync stays off unless src/sync/config.js has a URL + anon key. attach()
  // happens in startApp() only with a session (I1). Re-sync when the network
  // returns and as the app goes to the background (docs/REVIEW-2.md I17).
  if (isConfigured()) {
    window.addEventListener('online', () => sync.syncNow().catch(() => {}));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') sync.syncNow().catch(() => {});
    });
  }

  // With sync configured and no saved session (and no remembered "without an
  // account" choice) the app opens on the sign-in gate; otherwise as before.
  if (await login.shouldShowLogin()) {
    showLogin();
    return;
  }
  await startApp();
}

boot().catch((err) => {
  console.error('boot failed', err);
  el.screen.replaceChildren(h('p', { text: String(err?.message ?? err) }));
});
