/**
 * Entry gate — a normal app sign-in screen shown before anything else.
 *
 * Shown only when sync is configured AND there is no saved session AND the
 * user has not chosen "continue without an account". With an empty
 * src/sync/config.js (local-only build) the gate is skipped and the app opens
 * as always, with no request.
 *
 * The provider buttons come from src/sync/providers.js: `password` is the form
 * itself and `google` is enabled, so its button is painted above the email
 * form (with the "or" separator) without this file knowing about Google.
 *
 * Guest choice = meta `guest` (private store, never synced). It survives
 * reloads; signing out clears it, so the gate comes back.
 */
import { t, subscribe } from '../i18n.js';
import { h, reset } from '../dom.js';
import storage from '../storage.js';
import { sync, GUEST_KEY } from '../sync/client.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';
import {
  PROVIDERS,
  enabledOAuthProviders,
  signInWithOAuth,
} from '../sync/providers.js';
import { createPasswordForm } from '../auth/password-form.js';

export const titleKey = 'login.title';

const STYLE_ID = 'login-style';
const CSS = `
body[data-auth] #app-header, body[data-auth] #app-nav { display: none; }
body[data-auth] .screen { padding-bottom: var(--pad); }
.login { display: flex; flex-direction: column; gap: 1rem; max-width: 26rem; margin: 0 auto;
  min-height: calc(100dvh - 2 * var(--pad)); justify-content: center; }
.login-mark { width: 64px; height: 64px; display: grid; place-items: center; margin: 0 auto;
  border: 1.5px solid var(--edge); border-radius: 50%; background: var(--surface);
  font-family: var(--font-hanzi); font-size: 2rem; color: var(--ink); }
.login-title { margin: 0; text-align: center; font-size: var(--fs-xl, 1.5rem); }
.login-tagline { margin: 0; text-align: center; color: var(--ink-soft); }
.login-providers { display: flex; flex-direction: column; gap: 0.5rem; }
.login-provider { min-height: 44px; padding: 0 1rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; }
.login-or { display: flex; align-items: center; gap: 0.75rem; margin: 0; color: var(--ink-soft);
  font-size: var(--fs-sm); }
.login-or::before, .login-or::after { content: ""; flex: 1 1 0; height: 1px; background: var(--line); }
.login-guest { width: 100%; min-height: 48px; padding: 0.55rem 1rem; border: 1.5px solid var(--accent);
  border-radius: var(--radius); background: var(--accent-wash); color: var(--ink); font: inherit;
  font-weight: 600; cursor: pointer; }
.login-guest:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.login-guest-hint { margin: 0; text-align: center; color: var(--ink-soft); font-size: var(--fs-sm); }
.login-error { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: var(--fs-sm); }
.login-error:focus { outline: 3px solid var(--focus); outline-offset: 2px; }
`;

function ensureStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/**
 * The boot decision, pure: 'login' = entry screen, 'app' = Home.
 * Config empty -> app (local-only build, no gate, no request).
 */
export function gateState({ configured = false, session = null, guest = false } = {}) {
  if (!configured) return 'app';
  if (session?.access_token) return 'app';
  if (guest) return 'app';
  return 'login';
}

/** Reads the saved state and answers gateState(). */
export async function shouldShowLogin({ syncClient = sync, store = storage, config = SYNC_CONFIG } = {}) {
  const session = await syncClient.getSession();
  const guest = Boolean(await store.get('meta', GUEST_KEY));
  return gateState({ configured: isConfigured(config), session, guest }) === 'login';
}

/** Draws the full-screen entry gate. `ctx.onDone()` continues into the app. */
export function render(container, ctx = {}) {
  const {
    store = storage,
    syncClient = sync,
    providers = PROVIDERS,
    config = SYNC_CONFIG,
    onDone = () => {},
  } = ctx;
  ensureStyles();
  let unsubscribe = null;

  function paint() {
    reset(container);
    const oauth = enabledOAuthProviders(providers);
    const form = createPasswordForm({
      legend: 'account.signInTitle',
      idPrefix: 'login',
      onSubmit: (mode, email, password) =>
        mode === 'signup'
          ? syncClient.signUpWithPassword(email, password)
          : syncClient.signInWithPassword(email, password),
      onSuccess: async () => {
        await store.remove('meta', GUEST_KEY);
        onDone();
      },
    });

    const section = h(
      'section',
      { class: 'login', 'aria-labelledby': 'login-title' },
      h('div', { class: 'login-mark', 'aria-hidden': 'true', text: '中' }),
      h('h1', { id: 'login-title', class: 'login-title', text: t('app.title') }),
      h('p', { class: 'login-tagline', text: t('login.tagline') }),
    );

    if (oauth.length) {
      section.append(
        h(
          'div',
          { class: 'login-providers' },
          ...oauth.map((provider) =>
            h('button', {
              type: 'button',
              class: 'login-provider',
              'data-provider': provider.id,
              text: t(provider.labelKey),
              onclick: () => signInWithOAuth(provider.id, { config }),
            }),
          ),
        ),
        h('p', { class: 'login-or', text: t('login.or') }),
      );
    }

    section.append(
      form.node,
      h('button', {
        type: 'button',
        class: 'login-guest',
        text: t('login.guest'),
        onclick: async () => {
          await store.set('meta', GUEST_KEY, true);
          onDone();
        },
      }),
      h('p', { class: 'login-guest-hint', text: t('login.guestHint') }),
    );

    container.append(section);
    container.focus?.({ preventScroll: true });
  }

  unsubscribe = subscribe(() => paint());
  paint();
  return () => {
    if (unsubscribe) unsubscribe();
  };
}