/**
 * Account screen — #/extras/account
 *
 * Optional cross-device sync (src/sync/*). Sync is OFF by default: with an
 * empty src/sync/config.js the screen shows only "Sync is not configured" and
 * never makes a network request. With a configured Supabase project it offers
 * email + password sign-in / sign-up (no email is sent: the project has
 * "Confirm email" disabled), "Sync now", the last sync time, deleting the
 * server copy and a clear privacy notice.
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
import { t, subscribe } from '../i18n.js';
import { h, reset } from '../dom.js';
import { sync } from '../sync/client.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';

export const titleKey = 'account.title';

/** Supabase auth `code` -> message key. */
const AUTH_ERRORS = {
  invalid_credentials: 'account.errorInvalidCredentials',
  user_already_exists: 'account.errorUserExists',
  email_exists: 'account.errorUserExists',
  weak_password: 'account.errorWeakPassword',
  over_request_rate_limit: 'account.errorRateLimit',
  over_email_send_rate_limit: 'account.errorRateLimit',
  too_many_requests: 'account.errorRateLimit',
};

const MIN_PASSWORD = 8;

const STYLE_ID = 'account-style';
const CSS = `
.account { display: flex; flex-direction: column; gap: 0.75rem; }
.account-status { margin: 0; color: var(--fg-soft); }
.account-hint { margin: 0; color: var(--fg-soft); font-size: 0.9rem; }
.account-field { display: flex; flex-direction: column; gap: 0.35rem; margin: 0 0 0.5rem; }
.account-field span { font-size: 0.9rem; color: var(--fg-soft); }
.account-password { display: flex; gap: 0.4rem; align-items: stretch; }
.account-password input { flex: 1 1 0; width: auto; min-width: 0; }
.account-reveal { min-width: 44px; min-height: 44px; padding: 0 0.7rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; }
.account-modes { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0 0 0.75rem; }
.account-mode { min-height: 44px; padding: 0 0.9rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; }
.account-mode[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); font-weight: 600; }
.account-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.account-actions button {
  min-height: 44px; padding: 0 0.8rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit;
}
.account-actions button[data-danger="true"] { color: var(--danger); border-color: var(--danger); }
.account-message { margin: 0; color: var(--fg-soft); font-size: 0.9rem; }
.account-error { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: 0.9rem; }
.account-error:focus { outline: 3px solid var(--focus); outline-offset: 2px; }
`;

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/** Formats a sync timestamp, or "never" when there is none. */
function formatWhen(ts) {
  return ts ? new Date(ts).toLocaleString() : t('account.never');
}

/** Turns an auth failure into a translated sentence. */
function authErrorText(result) {
  if (result.reason === 'offline') return t('account.errorOffline');
  if (result.reason === 'confirm-email') return t('account.errorConfirmEmail');
  const key = AUTH_ERRORS[result.code];
  if (key) return t(key);
  if (result.status === 401) return t('account.errorInvalidCredentials');
  if (result.status === 429) return t('account.errorRateLimit');
  return t('account.authFailed');
}

export function render(container, ctx = {}) {
  ensureStyles(document);
  let unsubscribe = null;
  let message = '';
  let error = '';
  let mode = 'signin'; // 'signin' | 'signup'
  let reveal = false;
  let confirmingDelete = false;
  let email = '';

  const card = (key, ...children) =>
    h('section', { class: 'card' }, h('h2', { text: t(key) }), ...children);
  const hint = (key, params) => h('p', { class: 'account-hint', text: t(key, params) });

  async function paint() {
    reset(container);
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
    if (session?.access_token) {
      container.dataset.state = 'signed-in';
      section.append(
        card(
          titleKey,
          h('p', { class: 'account-status', text: t('account.signedInAs', { email: session.email ?? '' }) }),
          h('p', { class: 'account-hint', text: `${t('account.lastSync')}: ${formatWhen(await sync.lastSync())}` }),
          h('p', { class: 'account-hint', text: t('account.pending', { count: await sync.pending() }) }),
        ),
      );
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
      section.append(signInCards());
    }

    if (error) {
      const alert = h('p', { class: 'account-error', role: 'alert', tabindex: '-1', text: error });
      section.append(alert);
      // Move the focus to the message so a screen reader reads it (and so a
      // keyboard user is not left guessing what went wrong).
      setTimeout(() => alert.focus?.(), 0);
    }
    if (message) section.append(h('p', { class: 'account-message', role: 'status', text: message }));
    section.append(card('account.privacyTitle', hint('account.privacy')));
    container.append(section);
    container.focus?.({ preventScroll: true });
  }

  /** Email + password, with a sign in / create account switch. */
  function signInCards() {
    const signingUp = mode === 'signup';
    const emailInput = h('input', {
      type: 'email',
      id: 'account-email',
      class: 'field account-email',
      name: 'email',
      autocomplete: 'email',
      required: true,
      value: email,
      placeholder: t('account.emailPlaceholder'),
      oninput: (event) => {
        email = event.target.value.trim();
      },
    });
    const passwordInput = h('input', {
      type: reveal ? 'text' : 'password',
      id: 'account-password',
      class: 'field account-password-input',
      name: 'password',
      autocomplete: signingUp ? 'new-password' : 'current-password',
      required: true,
      minlength: String(MIN_PASSWORD),
      placeholder: t('account.passwordPlaceholder'),
    });

    const submit = async () => {
      const emailValue = String(emailInput.value ?? email).trim();
      const passwordValue = String(passwordInput.value ?? '');
      error = '';
      message = '';
      if (!emailValue) {
        error = t('account.errorEmail');
        await paint();
        return;
      }
      if (passwordValue.length < MIN_PASSWORD) {
        error = t('account.errorShortPassword', { min: MIN_PASSWORD });
        await paint();
        return;
      }
      email = emailValue;
      const result = signingUp
        ? await sync.signUpWithPassword(emailValue, passwordValue)
        : await sync.signInWithPassword(emailValue, passwordValue);
      // The password is not kept anywhere: repaint rebuilds the field empty.
      passwordInput.value = '';
      if (result.ok) {
        message = t('account.signedInOk');
        await paint();
        return;
      }
      error = authErrorText(result);
      await paint();
    };

    return h(
      'section',
      { class: 'card' },
      h('h2', { text: t('account.signInTitle') }),
      h(
        'div',
        { class: 'account-modes', role: 'group', 'aria-label': t('account.modeLabel') },
        h('button', {
          type: 'button',
          class: 'account-mode',
          'aria-pressed': mode === 'signin' ? 'true' : 'false',
          text: t('account.signIn'),
          onclick: async () => {
            mode = 'signin';
            error = '';
            await paint();
          },
        }),
        h('button', {
          type: 'button',
          class: 'account-mode',
          'aria-pressed': signingUp ? 'true' : 'false',
          text: t('account.createAccount'),
          onclick: async () => {
            mode = 'signup';
            error = '';
            await paint();
          },
        }),
      ),
      h('label', { class: 'account-field', for: 'account-email' }, h('span', { text: t('account.emailLabel') }), emailInput),
      h(
        'div',
        { class: 'account-field' },
        h('label', { class: 'account-field-label', for: 'account-password' }, h('span', { text: t('account.passwordLabel') })),
        h(
          'div',
          { class: 'account-password' },
          passwordInput,
          h('button', {
            type: 'button',
            class: 'account-reveal',
            'aria-pressed': 'false',
            text: t('account.showPassword'),
            onclick: (event) => {
              // Flip the field in place: no repaint, so whatever was typed is
              // kept only in the input (never in our state).
              reveal = !reveal;
              passwordInput.type = reveal ? 'text' : 'password';
              event.currentTarget.setAttribute('aria-pressed', reveal ? 'true' : 'false');
              event.currentTarget.textContent = t(reveal ? 'account.hidePassword' : 'account.showPassword');
            },
          }),
        ),
      ),
      hint('account.noRecovery'),
      h('button', {
        type: 'button',
        class: 'account-submit btn primary block',
        text: t(signingUp ? 'account.createAccount' : 'account.signIn'),
        onclick: submit,
      }),
    );
  }

  /** Runs an action, turns its outcome into a message, repaints. */
  async function run(action, successKey) {
    message = '';
    error = '';
    const result = await action;
    if (result.ok) message = successKey ? t(successKey) : '';
    else if (result.reason === 'offline') message = t('account.offline');
    else if (result.reason === 'not-signed-in') message = t('account.signedOut');
    else if (result.reason !== 'not-configured') message = t('account.syncFailed');
    await paint();
  }

  unsubscribe = subscribe(() => paint());
  paint();

  return () => {
    if (unsubscribe) unsubscribe();
  };
}