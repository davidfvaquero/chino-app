/**
 * Entry gate — a normal app sign-in screen shown before anything else.
 *
 * Shown only when sync is configured AND there is no saved session AND the
 * user has not chosen "continue without an account". With an empty
 * src/sync/config.js (local-only build) the gate is skipped and the app opens
 * as always, with no request.
 *
 * The provider buttons come from src/sync/providers.js, narrowed by what the
 * SERVER reports (`GET /auth/v1/settings`, src/auth/providers-settings.js,
 * asked once per browser session). With the Email provider off — the
 * recommended setup, docs/SYNC.md — the email form and its "if you forget your
 * password" note are not drawn at all: Google and the guest link only. With
 * Google off, the Google button disappears. If the server cannot be asked,
 * the static list decides (today: both), exactly as before.
 *
 * Guest choice = meta `guest` (private store, never synced). It survives
 * reloads; signing out clears it, so the gate comes back.
 */
import { t, getLocale, subscribe } from '../i18n.js';
import { h, reset } from '../dom.js';
import storage from '../storage.js';
import { sync, GUEST_KEY } from '../sync/client.js';
import { GATE_KEY, GATE_VERSION, tokenExpiry } from '../auth/session.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';
import {
  PROVIDERS,
  enabledOAuthProviders,
  hasPasswordForm,
  signInOptions,
} from '../sync/providers.js';
import {
  createForgotPassword,
  createPasswordForm,
  createResetPassword,
  createVerifyEmailNotice,
} from '../auth/password-form.js';
import { authSettings as defaultAuthSettings, applyAuthSettings } from '../auth/providers-settings.js';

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
.login-guest { width: 100%; min-height: 48px; padding: 0.55rem 1rem; border: 1.5px solid var(--accent);
  border-radius: var(--radius); background: var(--accent-wash); color: var(--ink); font: inherit;
  font-weight: 600; cursor: pointer; }
.login-guest:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.login-guest-hint { margin: 0; text-align: center; color: var(--ink-soft); font-size: var(--fs-sm); }
.login-checking { margin: 0; text-align: center; color: var(--ink-soft); font-size: var(--fs-sm); }
.login-skeleton { display: flex; flex-direction: column; gap: 0.5rem; }
.login-skeleton-bar { height: 48px; border-radius: var(--radius); background: var(--edge); opacity: 0.35; }
.login-skeleton-bar.login-skeleton-short { height: 44px; }
.login-error { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: var(--fs-sm); }
.login-error:focus { outline: 3px solid var(--focus); outline-offset: 2px; }
.login-merge-hint { margin: 0; text-align: center; color: var(--ink-soft); font-size: var(--fs-sm); }
.login-flow { display: flex; flex-direction: column; gap: 0.75rem; }
`;

/**
 * The entry gate is its own document state: main.js only sets <title> and
 * `lang` once the app starts, so the gate has to do it itself (and again on a
 * language change, because it repaints without the shell).
 */
function applyDocumentLanguage(doc = globalThis.document) {
  if (!doc?.documentElement) return;
  doc.documentElement.lang = getLocale();
  doc.title = t('app.title');
}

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

/** The gate migration mark lives with the session (src/auth/session.js), which
 *  is the only owner of the saved session and of what signing out clears. */
export { GATE_KEY, GATE_VERSION, tokenExpiry };

/**
 * "gate v2": the first boot of this version forgets a `guest` choice saved by
 * an older build, so the entry screen comes back once (a valid session still
 * goes straight to the app). Runs once per browser, then never again.
 */
async function migrateGate(store) {
  if ((await store.get('meta', GATE_KEY)) === GATE_VERSION) return;
  await store.remove('meta', GUEST_KEY);
  await store.set('meta', GATE_KEY, GATE_VERSION);
}

/**
 * The session's validity is decided by src/auth/session.js alone (it refreshes,
 * keeps an offline session and drops a dead one). The gate only asks.
 */
async function liveSession(session, { syncClient }) {
  if (!session?.access_token) return null;
  if (typeof syncClient.live === 'function') return syncClient.live(session);
  return session;
}

/** Reads the saved state and answers gateState(). */
export async function shouldShowLogin({ syncClient = sync, store = storage, config = SYNC_CONFIG, now = Date.now() } = {}) {
  if (!isConfigured(config)) return false;
  await migrateGate(store);
  const session = await liveSession(await syncClient.getSession(), { syncClient, store, now });
  const guest = Boolean(await store.get('meta', GUEST_KEY));
  return gateState({ configured: true, session, guest }) === 'login';
}

/** Draws the full-screen entry gate. `ctx.onDone()` continues into the app. */
export function render(container, ctx = {}) {
  const {
    store = storage,
    syncClient = sync,
    providers = PROVIDERS,
    config = SYNC_CONFIG,
    authSettings = defaultAuthSettings,
    onDone = () => {},
  } = ctx;
  ensureStyles();
  let unsubscribe = null;
  let disposed = false;
  // null = the server has not answered yet; after decide() it is the answer
  // ({email, google}) or null when there was none (static list decides).
  let settings = null;
  let decided = false;
  // 'gate' | 'check-email' | 'forgot'. The last two keep the user moving even
  // with no session: «Resend», «Change email», «Continue without an account».
  let screen = 'gate';
  let flowEmail = '';
  let flowMode = 'signup';
  let resendAt = 0;
  let flowNode = null;

  /** Height for the provider block while the server is being asked: the email
   *  form must never appear (or flash) before the answer arrives. */
  function optionsSkeleton() {
    return [
      h('p', { class: 'login-checking', role: 'status', text: t('login.checking') }),
      h(
        'div',
        { class: 'login-skeleton', 'aria-hidden': 'true' },
        h('div', { class: 'login-skeleton-bar' }),
        h('div', { class: 'login-skeleton-bar login-skeleton-short' }),
      ),
    ];
  }

  function guestButton() {
    return h('button', {
      type: 'button',
      class: 'login-guest',
      text: t('login.guest'),
      onclick: async () => {
        await store.set('meta', GUEST_KEY, true);
        onDone();
      },
    });
  }

  function showFlow(next, data = {}) {
    if (flowNode?.destroy) flowNode.destroy();
    flowNode = null;
    screen = next;
    if ('email' in data) flowEmail = data.email;
    if ('mode' in data) flowMode = data.mode;
    if ('resendAt' in data) resendAt = data.resendAt;
    paint();
  }

  function paint() {
    applyDocumentLanguage();
    if (flowNode?.destroy) flowNode.destroy();
    flowNode = null;
    reset(container);
    const effective = applyAuthSettings(providers, settings);
    const section = h(
      'section',
      {
        class: 'login',
        'aria-labelledby': 'login-title',
        'aria-busy': decided ? null : 'true',
      },
      h('div', { class: 'login-mark', 'aria-hidden': 'true', text: '中' }),
      h('h1', { id: 'login-title', class: 'login-title', text: t('app.title') }),
      h('p', { class: 'login-tagline', text: t('login.tagline') }),
    );

    if (screen === 'check-email') {
      flowNode = createVerifyEmailNotice({
        email: flowEmail,
        mode: flowMode,
        resendAt,
        onResend: async (email) => {
          const result = await syncClient.resendConfirmation?.(email) ?? { ok: true };
          if (result?.ok) resendAt = Date.now() + 60_000;
          return result;
        },
        onChangeEmail: () => showFlow('gate', { email: '' }),
      });
      section.append(flowNode.node);
    } else if (screen === 'forgot') {
      flowNode = createForgotPassword({
        email: flowEmail,
        onSubmit: (email) => syncClient.requestPasswordRecovery?.(email) ?? Promise.resolve({ ok: true }),
        onBack: () => showFlow('gate', {}),
      });
      section.append(flowNode.node);
    } else {
      // No email + password form when the server has the Email provider off (N4).
      const form = decided && hasPasswordForm(effective)
        ? createPasswordForm({
          legend: 'account.signInTitle',
          idPrefix: 'login',
          email: flowEmail,
          onSubmit: (mode, email, password) =>
            mode === 'signup'
              ? syncClient.signUpWithPassword(email, password)
              : syncClient.signInWithPassword(email, password),
          onSuccess: async () => {
            await store.remove('meta', GUEST_KEY);
            onDone();
          },
          onUnconfirmed: (result, mode, email) =>
            showFlow('check-email', { email: result?.email ?? email, mode, resendAt: 0 }),
          onForgot: (email) => showFlow('forgot', { email }),
        })
        : null;

      if (decided) {
        section.append(...signInOptions(effective, { config, returnTo: '#/home', withForm: Boolean(form) }));
        // Supabase links identities with the same verified address by itself:
        // say it so nobody creates a second account «just in case».
        if (enabledOAuthProviders(effective).length) {
          section.append(h('p', { class: 'login-merge-hint', text: t('login.googleMergeHint') }));
        }
      } else {
        section.append(...optionsSkeleton());
      }
      if (form) section.append(form.node);
    }

    section.append(guestButton(), h('p', { class: 'login-guest-hint', text: t('login.guestHint') }));
    container.append(section);
    container.focus?.({ preventScroll: true });
  }

  /** One question to the server, in the background; the skeleton covers it. */
  async function decide() {
    const answer = await authSettings.get().catch(() => null);
    if (disposed) return;
    settings = answer;
    decided = true;
    paint();
  }

  unsubscribe = subscribe(() => paint());
  paint();
  decide();
  return () => {
    disposed = true;
    if (unsubscribe) unsubscribe();
    if (flowNode?.destroy) flowNode.destroy();
  };
}

/**
 * The «type=recovery» return: the recovery link already saved its session, so
 * the only thing left is choosing a new password. `onDone()` enters the app.
 */
export function renderResetPassword(container, ctx = {}) {
  const { syncClient = sync, onDone = () => {}, email = '' } = ctx;
  ensureStyles();
  applyDocumentLanguage();
  reset(container);
  const form = createResetPassword({
    onSubmit: (password) => syncClient.updatePassword(password),
    onDone: () => onDone(),
  });
  const section = h(
    'section',
    { class: 'login', 'aria-labelledby': 'login-title' },
    h('div', { class: 'login-mark', 'aria-hidden': 'true', text: '中' }),
    h('h1', { id: 'login-title', class: 'login-title', text: t('app.title') }),
    email ? h('p', { class: 'login-tagline', text: email }) : null,
    form.node,
  );
  container.append(section);
  container.focus?.({ preventScroll: true });
}

