/**
 * Account screen — #/extras/account
 *
 * Optional cross-device sync (src/sync/*). Sync is OFF by default: with an
 * empty src/sync/config.js the screen shows only "Sync is not configured" and
 * never makes a network request. With a configured Supabase project it offers
 * Google sign-in and, only when the SERVER reports the Email provider on
 * (`GET /auth/v1/settings`, src/auth/providers-settings.js), the email +
 * password form. Email off is the recommended setup (REVIEW-thermo-cuentas N4,
 * docs/SYNC.md); if the server cannot be asked the static list decides. It also
 * shows "Sync now",
 * the last sync time, deleting the server copy and a clear privacy notice.
 *
 * The password is only sent to Supabase once and then discarded: it is never
 * stored, logged, queued for sync nor written to the backup.
 *
 * Contract: `titleKey` + `render(container, ctx)` (same shape as every screen).
 * All UI text via t() from src/locales/en.d/account.json.
 *
 * Test hooks: `container.dataset.state` = 'not-configured' | 'signed-out' |
 * 'signed-in'.
 */
import { t, getLocale, subscribe } from '../i18n.js';
import { h, reset } from '../dom.js';
import { sync } from '../sync/client.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';
import { PROVIDERS, hasPasswordForm, signInOptions } from '../sync/providers.js';
import {
  createForgotPassword,
  createPasswordForm,
  createResetPassword,
  createVerifyEmailNotice,
} from '../auth/password-form.js';
import { authSettings as defaultAuthSettings, applyAuthSettings } from '../auth/providers-settings.js';

export const titleKey = 'account.title';

const STYLE_ID = 'account-style';
const CSS = `
.account { display: flex; flex-direction: column; gap: 0.75rem; }
.account-status { margin: 0; color: var(--fg-soft); }
.account-hint { margin: 0; color: var(--fg-soft); font-size: 0.9rem; }
.account-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.account-actions button {
  min-height: 44px; padding: 0 0.8rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit;
}
.account-actions button[data-danger="true"] { color: var(--danger); border-color: var(--danger); }
.account-message { margin: 0; color: var(--fg-soft); font-size: 0.9rem; }
.account-methods { margin: 0; color: var(--fg-soft); }
.account-password-toggle { min-height: 44px; padding: 0 0.8rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; margin-top: 0.5rem; }
.account-server-down { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: 0.9rem; }
.account-skeleton { display: flex; flex-direction: column; gap: 0.5rem; }
.account-skeleton-bar { height: 48px; border-radius: var(--radius); background: var(--edge); opacity: 0.35; }
`;

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/** Formats a sync timestamp in the app language, or "never" when there is none. */
function formatWhen(ts) {
  return ts
    ? new Date(ts).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
    : t('account.never');
}

export function render(container, { providers = PROVIDERS, authSettings = defaultAuthSettings } = {}) {
  ensureStyles(document);
  let unsubscribe = null;
  let disposed = false;
  // The server's answer: null until it arrives; { email, google } once it did.
  let settings = null;
  let settingsReady = false;
  let paintToken = 0;
  let message = '';
  let confirmingDelete = false;
  let email = '';
  let serverDown = false;
  let pinging = false;
  // Signed-out flows: 'gate' | 'forgot' | 'verify-email'.
  let flow = 'gate';
  let flowEmail = '';
  let flowMode = 'signup';
  let flowNode = null;
  // Signed-in: providers linked to this account (['email','google']) and
  // whether the «change/add password» form is open.
  let linked = null;
  let askingIdentities = false;
  let passwordForm = false;
  let passwordTitle = 'account.addPasswordTitle';

  const card = (key, ...children) =>
    h('section', { class: 'card' }, h('h2', { text: t(key) }), ...children);
  const hint = (key, params) => h('p', { class: 'account-hint', text: t(key, params) });

  async function paint() {
    if (disposed) return; // a late identities/ping answer must not paint over another screen
    if (flowNode?.destroy) flowNode.destroy();
    flowNode = null;
    reset(container);
    // Two paints can overlap (the settings answer lands while the session is
    // being read): only the newest one may append, or the screen doubles.
    const token = ++paintToken;
    const section = h('section', { class: 'account' });

    if (!isConfigured(SYNC_CONFIG)) {
      container.dataset.state = 'not-configured';
      section.append(
        card(titleKey, h('p', { class: 'account-status', text: t('account.notConfigured') }), hint('account.notConfiguredHint')),
      );
      container.append(section);
      container.focus?.({ preventScroll: true });
      return;
    }

    const session = await sync.getSession();
    if (disposed || token !== paintToken) return;
    if (session?.access_token) {
      container.dataset.state = 'signed-in';
      section.append(
        card(
          titleKey,
          h('p', { class: 'account-status', text: t('account.signedInAs', { email: session.email ?? '' }) }),
          h('p', { class: 'account-hint', text: `${t('account.lastSync')}: ${formatWhen(await sync.lastSync())}` }),
          h('p', { class: 'account-hint', text: t('account.pending', { count: await sync.pending() }) }),
          ...(serverDown ? [h('p', { class: 'account-server-down', role: 'status', text: t('account.serverDown') })] : []),
        ),
      );
      section.append(methodsCard());
      if (passwordForm) section.append(passwordCard());
      section.append(
        h(
          'div',
          { class: 'account-actions' },
          h('button', { type: 'button', class: 'account-sync', text: t('account.syncNow'), onclick: () => run(sync.syncNow(), 'account.syncDone') }),
          h('button', { type: 'button', class: 'account-signout', text: t('account.signOut'), onclick: () => run(sync.signOut()) }),
          h('button', {
            type: 'button',
            class: 'account-delete',
            'data-danger': 'true',
            text: t(confirmingDelete ? 'account.deleteYes' : 'account.deleteData'),
            onclick: async () => {
              if (!confirmingDelete) {
                confirmingDelete = true;
                message = t('account.deleteConfirm');
                await paint();
                return;
              }
              confirmingDelete = false;
              const result = await sync.deleteRemoteData();
              message = result.ok ? t('account.deleted') : t('account.deleteFailed');
              await paint();
            },
          }),
        ),
      );
    } else {
      container.dataset.state = 'signed-out';
      // The linked methods belong to the account that was signed in: ask again next time.
      linked = null;
      passwordForm = false;
      const effective = applyAuthSettings(providers, settings);
      if (flow === 'forgot') {
        flowNode = createForgotPassword({
          email: flowEmail,
          onSubmit: (value) => sync.requestPasswordRecovery(value),
          onBack: () => { flow = 'gate'; paint(); },
        });
        section.append(flowNode.node);
      } else if (flow === 'verify-email') {
        flowNode = createVerifyEmailNotice({
          email: flowEmail,
          mode: flowMode,
          onResend: (value) => sync.resendConfirmation(value),
          onChangeEmail: () => { flow = 'gate'; paint(); },
        });
        section.append(flowNode.node);
        section.append(signInCard());
      } else if (!settingsReady) {
        // The email form must not flash before the server says if Email is on.
        section.append(
          h('p', { class: 'account-hint', role: 'status', text: t('account.checking') }),
          h(
            'div',
            { class: 'account-skeleton', 'aria-hidden': 'true' },
            h('div', { class: 'account-skeleton-bar' }),
            h('div', { class: 'account-skeleton-bar' }),
          ),
        );
      } else {
        // Same Google button as the entry screen, then the email form below with «o».
        section.append(...signInOptions(effective, {
          config: SYNC_CONFIG,
          returnTo: '#/extras/account',
          withForm: hasPasswordForm(effective),
        }));
        // The email + password form only when the server has its provider on (N4).
        if (hasPasswordForm(effective)) section.append(signInCard());
      }
    }

    if (disposed || token !== paintToken) return;
    if (message) section.append(h('p', { class: 'account-message', role: 'status', text: message }));
    section.append(card('account.privacyTitle', hint('account.privacy')));
    container.append(section);
    container.focus?.({ preventScroll: true });

    // While signed in, check the server without blocking the screen: if it does
    // not answer, say so and reassure that the local copy is still safe.
    if (session?.access_token && !pinging && typeof sync.ping === 'function') {
      pinging = true;
      sync.ping().then((result) => {
        pinging = false;
        const down = !result?.ok;
        if (down !== serverDown) {
          serverDown = down;
          paint();
        }
      }).catch(() => { pinging = false; });
    }
  }

  /** The same email + password form as the entry screen (src/auth/password-form.js). */
  function signInCard() {
    return createPasswordForm({
      legend: 'account.signInTitle',
      idPrefix: 'account',
      email,
      onSubmit: (mode, value, password) =>
        mode === 'signup'
          ? sync.signUpWithPassword(value, password)
          : sync.signInWithPassword(value, password),
      onSuccess: async (result, mode, value) => {
        email = value;
        message = t('account.signedInOk');
        serverDown = false;
        sync.attach?.(); // I1: only with a session do local writes queue
        await paint();
        // First sign in on this device: pull, merge the local progress and push
        // the result (src/sync/client.js syncNow) so nothing is lost.
        sync.syncNow().catch(() => {});
      },
      onUnconfirmed: (result, mode, value) => {
        flow = 'verify-email';
        flowMode = mode;
        flowEmail = result?.email ?? value;
        paint();
      },
      onForgot: (value) => {
        flow = 'forgot';
        flowEmail = value;
        paint();
      },
    }).node;
  }

  /** The sign-in methods Supabase has linked to this account (identities). */
  function methodsCard() {
    if (linked === null && !askingIdentities && typeof sync.getUser === 'function') {
      askingIdentities = true;
      sync.getUser().then((result) => {
        askingIdentities = false;
        // Offline: keep the last answer (or none) instead of inventing one.
        if (!result?.ok) {
          if (linked === null) { linked = []; paint(); }
          return;
        }
        linked = result.providers ?? [];
        paint();
      }).catch(() => { askingIdentities = false; });
    }
    if (linked === null) {
      return card('account.methodsTitle', h('p', { class: 'account-hint', role: 'status', text: t('account.checking') }));
    }
    const names = linked.map((provider) =>
      provider === 'email' ? t('account.methodEmail') : provider === 'google' ? t('account.methodGoogle') : provider);
    const hasEmail = linked.includes('email');
    const text = names.length ? names.join(' · ') : t('account.methodsUnknown');
    return card(
      'account.methodsTitle',
      h('p', { class: 'account-methods', text }),
      ...(names.length
        ? [h('button', {
          type: 'button',
          class: 'account-password-toggle',
          text: t(hasEmail ? 'account.changePassword' : 'account.addPassword'),
          onclick: () => {
            passwordForm = !passwordForm;
            passwordTitle = hasEmail ? 'account.changePasswordTitle' : 'account.addPasswordTitle';
            paint();
          },
        })]
        : []),
    );
  }

  /** «Choose a new password», shared with the recovery return. */
  function passwordCard() {
    return createResetPassword({
      titleKey: passwordTitle,
      onSubmit: (password) => sync.updatePassword(password),
      onDone: async () => {
        passwordForm = false;
        message = t(passwordTitle === 'account.changePasswordTitle' ? 'account.passwordChanged' : 'account.passwordAdded');
        linked = null; // identities may have changed: ask again
        await paint();
      },
    }).node;
  }

  /** Runs an action, turns its outcome into a message, repaints. */
  async function run(action, successKey) {
    message = '';
    const result = await action;
    if (result.ok) {
      message = successKey ? t(successKey) : '';
      serverDown = false;
    } else if (result.reason === 'offline') message = t('account.offline');
    else if (result.reason === 'not-signed-in') message = t('account.signedOut');
    else if (result.reason !== 'not-configured') message = t('account.syncFailed');
    if (result && !result.ok && (result.reason === 'offline' || result.reason === 'http')) serverDown = true;
    await paint();
  }

  /** Asks the server which providers it has, once per session (silent failure). */
  async function decide() {
    const answer = await authSettings.get().catch(() => null);
    if (disposed) return;
    settings = answer;
    settingsReady = true;
    await paint();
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