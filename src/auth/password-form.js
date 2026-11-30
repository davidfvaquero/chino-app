/**
 * Email + password form, shared by the entry screen (src/screens/login.js) and
 * #/extras/account, so there is one sign in / create account experience.
 *
 * The password lives only inside the <input> while the user types: it is
 * passed to `onSubmit` once and the field is emptied straight after (never
 * stored, logged, synced or backed up).
 *
 * createPasswordForm({ onSubmit, onSuccess, mode, email, idPrefix })
 *   onSubmit(mode, email, password) -> Promise<result>   (sync.signInWithPassword…)
 *   onSuccess(result, mode, email)                       (parent repaints)
 * returns { node, getMode() }. Validation and auth errors are announced inside
 * the form itself (role="alert", aria-live="assertive").
 */
import { t } from '../i18n.js';
import { h } from '../dom.js';

export const MIN_PASSWORD = 8;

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

/** Turns an auth failure into a translated sentence. */
export function authErrorText(result) {
  if (!result) return t('account.authFailed');
  if (result.reason === 'offline') return t('account.errorOffline');
  if (result.reason === 'confirm-email') return t('account.errorConfirmEmail');
  const key = AUTH_ERRORS[result.code];
  if (key) return t(key);
  if (result.status === 401) return t('account.errorInvalidCredentials');
  if (result.status === 429) return t('account.errorRateLimit');
  return t('account.authFailed');
}

const STYLE_ID = 'password-form-style';
const CSS = `
.password-form { display: flex; flex-direction: column; gap: 0.75rem; }
.password-form-field { display: flex; flex-direction: column; gap: 0.35rem; margin: 0; }
.password-form-field span { font-size: 0.9rem; color: var(--ink-soft); }
.password-form-password { display: flex; gap: 0.4rem; align-items: stretch; }
.password-form-password input { flex: 1 1 0; width: auto; min-width: 0; }
.password-form-reveal { min-width: 44px; min-height: 44px; padding: 0 0.7rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; }
.password-form-modes { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0; }
.password-form-mode { min-height: 44px; padding: 0 0.9rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: var(--surface); color: inherit; font: inherit; }
.password-form-mode[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-wash); font-weight: 600; }
.password-form-hint { margin: 0; color: var(--ink-soft); font-size: 0.9rem; }
.password-form-submit { min-height: 44px; }
.password-form-error { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: 0.9rem; }
.password-form-error:focus { outline: 3px solid var(--focus); outline-offset: 2px; }
`;

function ensureStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

export function createPasswordForm({
  mode = 'signin',
  email = '',
  idPrefix = 'pf',
  legend = null,
  onSubmit,
  onSuccess,
} = {}) {
  ensureStyles();
  let currentMode = mode;
  let currentEmail = email;
  let error = '';
  let reveal = false;
  const root = h('form', { class: 'card password-form', novalidate: true });
  const emailId = `${idPrefix}-email`;
  const passwordId = `${idPrefix}-password`;

  async function submit(form) {
    const emailInput = form.querySelector(`#${emailId}`);
    const passwordInput = form.querySelector(`#${passwordId}`);
    const emailValue = String(emailInput?.value ?? currentEmail).trim();
    const passwordValue = String(passwordInput?.value ?? '');
    error = '';
    if (!emailValue) {
      error = t('account.errorEmail');
      build();
      return;
    }
    if (passwordValue.length < MIN_PASSWORD) {
      error = t('account.errorShortPassword', { min: MIN_PASSWORD });
      build();
      return;
    }
    currentEmail = emailValue;
    const result = await onSubmit?.(currentMode, emailValue, passwordValue);
    if (passwordInput) passwordInput.value = ''; // never keep the password
    if (result?.ok) {
      error = '';
      await onSuccess?.(result, currentMode, currentEmail);
      return;
    }
    error = authErrorText(result);
    build();
  }

  function build() {
    root.replaceChildren();
    if (legend) root.append(h('h2', { text: t(legend) }));
    const signingUp = currentMode === 'signup';

    const emailInput = h('input', {
      type: 'email',
      id: emailId,
      class: 'field',
      name: 'email',
      autocomplete: 'email',
      inputmode: 'email',
      required: true,
      placeholder: t('account.emailPlaceholder'),
    });
    emailInput.value = currentEmail;
    emailInput.addEventListener('input', (event) => {
      currentEmail = event.target.value;
    });

    const passwordInput = h('input', {
      type: reveal ? 'text' : 'password',
      id: passwordId,
      class: 'field',
      name: 'password',
      autocomplete: signingUp ? 'new-password' : 'current-password',
      required: true,
      minlength: String(MIN_PASSWORD),
      placeholder: t('account.passwordPlaceholder'),
    });

    const revealButton = h('button', {
      type: 'button',
      class: 'password-form-reveal',
      'aria-pressed': reveal ? 'true' : 'false',
      text: t(reveal ? 'account.hidePassword' : 'account.showPassword'),
      onclick: (event) => {
        // Flip the field in place: no rebuild, so whatever was typed is kept.
        reveal = !reveal;
        passwordInput.type = reveal ? 'text' : 'password';
        event.currentTarget.setAttribute('aria-pressed', reveal ? 'true' : 'false');
        event.currentTarget.textContent = t(reveal ? 'account.hidePassword' : 'account.showPassword');
      },
    });

    const setMode = (next) => {
      currentMode = next;
      error = '';
      build();
      // build() replaces the buttons: keep keyboard focus on the mode just chosen.
      root.querySelector('.password-form-mode[aria-pressed="true"]')?.focus();
    };

    root.append(
      h(
        'div',
        { class: 'password-form-modes', role: 'group', 'aria-label': t('account.modeLabel') },
        h('button', {
          type: 'button',
          class: 'password-form-mode',
          'aria-pressed': signingUp ? 'false' : 'true',
          text: t('account.signIn'),
          onclick: () => setMode('signin'),
        }),
        h('button', {
          type: 'button',
          class: 'password-form-mode',
          'aria-pressed': signingUp ? 'true' : 'false',
          text: t('account.createAccount'),
          onclick: () => setMode('signup'),
        }),
      ),
      h(
        'label',
        { class: 'password-form-field', for: emailId },
        h('span', { text: t('account.emailLabel') }),
        emailInput,
      ),
      h(
        'div',
        { class: 'password-form-field' },
        h('label', { for: passwordId }, h('span', { text: t('account.passwordLabel') })),
        h('div', { class: 'password-form-password' }, passwordInput, revealButton),
      ),
      h('p', { class: 'password-form-hint', text: t('account.noRecovery') }),
      h('p', {
        class: 'password-form-error',
        role: 'alert',
        'aria-live': 'assertive',
        tabindex: '-1',
        hidden: !error,
        text: error,
      }),
      h('button', {
        type: 'submit',
        class: 'password-form-submit btn primary block',
        text: t(signingUp ? 'account.createAccount' : 'account.signIn'),
      }),
    );
    root.onsubmit = (event) => {
      event?.preventDefault?.();
      submit(root);
    };
    // Move the focus to the message so a screen reader reads it out.
    const alert = root.querySelector('.password-form-error');
    if (error) setTimeout(() => alert?.focus?.(), 0);
  }

  build();
  return {
    node: root,
    getMode: () => currentMode,
  };
}