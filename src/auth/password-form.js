/**
 * Email + password form, shared by the entry screen (src/screens/login.js) and
 * #/extras/account, so there is one sign in / create account experience.
 *
 * The password lives only inside the <input> while the user types: it is
 * passed to `onSubmit` once and the field is emptied straight after (never
 * stored, logged, synced or backed up).
 *
 * createPasswordForm({ onSubmit, onSuccess, onUnconfirmed, onForgot, mode,
 *                      email, idPrefix })
 *   onSubmit(mode, email, password) -> Promise<result>   (sync.signInWithPassword…)
 *   onSuccess(result, mode, email)                       (parent repaints)
 *   onUnconfirmed(result, mode, email)                   (email not confirmed yet)
 *   onForgot(email)                                      ("I forgot my password")
 * returns { node, getMode() }. Validation and auth errors are announced inside
 * the form itself (role="alert", aria-live="assertive").
 *
 * The other email-account screens live here too, so the entry gate and
 * #/extras/account share them (same trick as the form):
 *   createVerifyEmailNotice({ email, mode, onResend, onChangeEmail })
 *   createForgotPassword({ email, onSubmit, onBack })
 *   createResetPassword({ onSubmit, onDone })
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
  email_not_confirmed: 'account.errorConfirmEmail',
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
.password-form-forgot { align-self: flex-start; min-height: 44px; padding: 0 0.2rem; border: 0;
  background: none; color: var(--accent); font: inherit; text-decoration: underline; cursor: pointer; }
.password-form-forgot:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.email-flow { display: flex; flex-direction: column; gap: 0.75rem; }
.email-flow h2 { margin: 0; }
.email-flow-text { margin: 0; color: var(--ink-soft); }
.email-flow .email-flow-ok { margin: 0; color: var(--ink); font-size: 0.9rem; }
.email-flow-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.email-flow-actions button { min-height: 44px; padding: 0 0.9rem; }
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
  onUnconfirmed,
  onForgot,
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
    // The address exists but is not confirmed: the parent shows the
    // «check your email» panel with «Resend», not a generic error.
    if (result?.reason === 'confirm-email' && onUnconfirmed) {
      error = '';
      await onUnconfirmed(result, currentMode, result.email ?? currentEmail);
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
      currentMode === 'signin' && onForgot
        ? h('button', {
          type: 'button',
          class: 'password-form-forgot',
          text: t('account.forgotPassword'),
          onclick: () => onForgot(currentEmail),
        })
        : h('p', { class: 'password-form-hint', text: t('account.noRecovery') }),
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

/* ------------------------------------------------ «check your email» panel --- */

/** Seconds «Resend» stays disabled after one send (Supabase's own minimum). */
export const RESEND_COOLDOWN_S = 60;

/**
 * «Revisa tu correo…» after a signup (or «Confirma tu correo» after a sign-in
 * with an unconfirmed address). «Resend» re-sends the signup link through
 * `onResend(email)` and then waits `cooldown` seconds; the parent persists
 * `resendAt` so a repaint does not reset the wait.
 */
export function createVerifyEmailNotice({
  email = '',
  mode = 'signup',
  onResend = null,
  onChangeEmail = null,
  resendAt = 0,
  now = () => Date.now(),
  cooldown = RESEND_COOLDOWN_S * 1000,
} = {}) {
  ensureStyles();
  let until = resendAt;
  let busy = false;
  let timer = null;
  const root = h('section', { class: 'card email-flow email-flow-verify', 'data-flow': 'verify-email' });
  const titleKey = mode === 'signup' ? 'account.checkEmailTitleSignup' : 'account.checkEmailTitleSignin';
  const textKey = mode === 'signup' ? 'account.checkEmailSent' : 'account.checkEmailNotConfirmed';

  const status = h('p', { class: 'email-flow-ok', role: 'status', hidden: true });
  const resend = h('button', {
    type: 'button',
    class: 'btn primary email-flow-resend',
    text: t('account.resend'),
    onclick: () => send(),
  });
  const change = onChangeEmail
    ? h('button', {
      type: 'button',
      class: 'email-flow-change',
      text: t('account.changeEmail'),
      onclick: () => onChangeEmail(),
    })
    : null;

  function left() {
    return Math.max(0, Math.ceil((until - now()) / 1000));
  }

  function refresh() {
    const seconds = left();
    resend.disabled = busy || seconds > 0;
    resend.textContent = seconds > 0 ? t('account.resendIn', { s: seconds }) : t('account.resend');
    if (seconds <= 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
    if (seconds > 0 && !timer) {
      timer = setInterval(refresh, 1000);
      timer?.unref?.();
    }
  }

  async function send() {
    if (busy || left() > 0) return;
    busy = true;
    status.hidden = true;
    refresh();
    const result = await onResend?.(email);
    busy = false;
    if (result?.ok) {
      until = now() + cooldown;
      status.textContent = t('account.resendSent');
      status.hidden = false;
    } else if (result?.reason === 'offline') {
      status.textContent = t('account.errorOffline');
      status.hidden = false;
    } else if (result?.status === 429) {
      status.textContent = t('account.errorRateLimit');
      status.hidden = false;
    } else {
      // Supabase does not say «that address has no account» here, and neither do we.
      until = now() + cooldown;
      status.textContent = t('account.resendSent');
      status.hidden = false;
    }
    refresh();
  }

  root.append(
    h('h2', { text: t(titleKey) }),
    h('p', { class: 'email-flow-text', text: t(textKey, { email }) }),
    status,
    h('div', { class: 'email-flow-actions' }, resend, ...(change ? [change] : [])),
  );
  refresh();
  return {
    node: root,
    destroy: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/* ------------------------------------------------------- «forgot password» --- */

/**
 * Asks for the address and calls `onSubmit(email)` (POST /auth/v1/recover).
 * The answer is deliberately neutral: «Si existe una cuenta, te hemos enviado
 * un correo» — the screen never says whether the address is registered.
 */
export function createForgotPassword({ email = '', onSubmit, onBack = null } = {}) {
  ensureStyles();
  let value = email;
  let error = '';
  let sent = false;
  let busy = false;
  const root = h('section', { class: 'card email-flow email-flow-forgot', 'data-flow': 'forgot' });
  const emailId = 'forgot-email';

  function build() {
    root.replaceChildren();
    if (sent) {
      root.append(
        h('h2', { text: t('account.forgotTitle') }),
        h('p', { class: 'email-flow-text', role: 'status', text: t('account.forgotSent') }),
        ...(onBack ? [h('button', { type: 'button', class: 'btn block email-flow-back', text: t('account.forgotBack'), onclick: () => onBack() })] : []),
      );
      return;
    }
    const input = h('input', {
      type: 'email',
      id: emailId,
      class: 'field',
      name: 'email',
      autocomplete: 'email',
      inputmode: 'email',
      required: true,
      placeholder: t('account.emailPlaceholder'),
    });
    input.value = value;
    input.addEventListener('input', (event) => { value = event.target.value; });
    const form = h(
      'form',
      { class: 'password-form', novalidate: true },
      h('h2', { text: t('account.forgotTitle') }),
      h('p', { class: 'email-flow-text', text: t('account.forgotHint') }),
      h('label', { class: 'password-form-field', for: emailId }, h('span', { text: t('account.emailLabel') }), input),
      h('p', { class: 'password-form-error', role: 'alert', 'aria-live': 'assertive', tabindex: '-1', hidden: !error, text: error }),
      h('button', { type: 'submit', class: 'btn primary block', disabled: busy, text: t('account.forgotSubmit') }),
    );
    form.onsubmit = (event) => {
      event?.preventDefault?.();
      submit();
    };
    root.append(form);
    if (onBack) root.append(h('button', { type: 'button', class: 'btn block email-flow-back', text: t('account.forgotBack'), onclick: () => onBack() }));
    if (error) setTimeout(() => root.querySelector('.password-form-error')?.focus?.(), 0);
  }

  async function submit() {
    if (busy) return;
    const typed = String(root.querySelector(`#${emailId}`)?.value ?? value).trim();
    value = typed;
    error = '';
    if (!typed) {
      error = t('account.errorEmail');
      build();
      return;
    }
    busy = true;
    build();
    const result = await onSubmit?.(typed);
    busy = false;
    if (result?.ok) {
      sent = true;
      build();
      return;
    }
    // Never leak whether the account exists: only transport/rate-limit errors
    // are named; every other failure shows the same neutral answer.
    if (result?.reason === 'offline') error = t('account.errorOffline');
    else if (result?.status === 429) error = t('account.errorRateLimit');
    else {
      sent = true;
      build();
      return;
    }
    build();
  }

  build();
  return { node: root };
}

/* ----------------------------------------------------- «choose new password» --- */

/**
 * New password + confirmation, 8 characters minimum, with «show». Calls
 * `onSubmit(password)` (PUT /auth/v1/user) and then `onDone()`.
 */
export function createResetPassword({ onSubmit, onDone, titleKey = 'account.resetTitle' } = {}) {
  ensureStyles();
  let error = '';
  let reveal = false;
  let busy = false;
  const root = h('form', { class: 'card password-form email-flow-reset', novalidate: true, 'data-flow': 'reset-password' });
  const firstId = 'reset-password';
  const secondId = 'reset-password-confirm';

  function build() {
    root.replaceChildren();
    const first = h('input', {
      type: reveal ? 'text' : 'password',
      id: firstId,
      class: 'field',
      name: 'new-password',
      autocomplete: 'new-password',
      required: true,
      minlength: String(MIN_PASSWORD),
      placeholder: t('account.passwordPlaceholder'),
    });
    const second = h('input', {
      type: reveal ? 'text' : 'password',
      id: secondId,
      class: 'field',
      name: 'confirm-password',
      autocomplete: 'new-password',
      required: true,
      minlength: String(MIN_PASSWORD),
      placeholder: t('account.passwordConfirmPlaceholder'),
    });
    const revealButton = h('button', {
      type: 'button',
      class: 'password-form-reveal',
      'aria-pressed': reveal ? 'true' : 'false',
      text: t(reveal ? 'account.hidePassword' : 'account.showPassword'),
      onclick: (event) => {
        reveal = !reveal;
        first.type = reveal ? 'text' : 'password';
        second.type = reveal ? 'text' : 'password';
        event.currentTarget.setAttribute('aria-pressed', reveal ? 'true' : 'false');
        event.currentTarget.textContent = t(reveal ? 'account.hidePassword' : 'account.showPassword');
      },
    });
    root.append(
      h('h2', { text: t(titleKey) }),
      h('p', { class: 'password-form-hint', text: t('account.resetHint', { min: MIN_PASSWORD }) }),
      h('label', { class: 'password-form-field', for: firstId }, h('span', { text: t('account.passwordNewLabel') }), first),
      h('label', { class: 'password-form-field', for: secondId }, h('span', { text: t('account.passwordConfirmLabel') }), second),
      revealButton,
      h('p', { class: 'password-form-error', role: 'alert', 'aria-live': 'assertive', tabindex: '-1', hidden: !error, text: error }),
      h('button', { type: 'submit', class: 'btn primary block', disabled: busy, text: t('account.resetSubmit') }),
    );
    root.onsubmit = (event) => {
      event?.preventDefault?.();
      submit(root);
    };
    if (error) setTimeout(() => root.querySelector('.password-form-error')?.focus?.(), 0);
  }

  async function submit(form) {
    if (busy) return;
    const first = form.querySelector(`#${firstId}`)?.value ?? '';
    const second = form.querySelector(`#${secondId}`)?.value ?? '';
    error = '';
    if (first.length < MIN_PASSWORD) {
      error = t('account.errorShortPassword', { min: MIN_PASSWORD });
      build();
      return;
    }
    if (first !== second) {
      error = t('account.passwordsDiffer');
      build();
      return;
    }
    busy = true;
    build();
    const result = await onSubmit?.(first);
    busy = false;
    if (result?.ok) {
      error = '';
      await onDone?.(result);
      return;
    }
    error = authErrorText(result);
    build();
  }

  build();
  return { node: root };
}