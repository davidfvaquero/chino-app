/**
 * Account screen — #/extras/account
 *
 * Optional cross-device sync (src/sync/*). Sync is OFF by default: with an
 * empty src/sync/config.js the screen shows only "Sync is not configured" and
 * never makes a network request. With a configured Supabase project it offers
 * Google sign-in (the email + password form only while its provider is on,
 * which is not the case without SMTP: REVIEW-thermo-cuentas N4), "Sync now",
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
import { t, subscribe } from '../i18n.js';
import { h, reset } from '../dom.js';
import { sync } from '../sync/client.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';
import { PROVIDERS, hasPasswordForm, signInOptions } from '../sync/providers.js';
import { createPasswordForm } from '../auth/password-form.js';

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
.account-server-down { margin: 0; padding: 0.5rem 0.7rem; border-radius: var(--radius);
  background: var(--danger-wash); color: var(--danger); font-size: 0.9rem; }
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

export function render(container, { providers = PROVIDERS } = {}) {
  ensureStyles(document);
  let unsubscribe = null;
  let message = '';
  let confirmingDelete = false;
  let email = '';
  let serverDown = false;
  let pinging = false;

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
          ...(serverDown ? [h('p', { class: 'account-server-down', role: 'status', text: t('account.serverDown') })] : []),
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
      // Same Google button as the entry screen, then the email form below with «o».
      section.append(...signInOptions(providers, {
        config: SYNC_CONFIG,
        returnTo: '#/extras/account',
        withForm: hasPasswordForm(providers),
      }));
      // The email + password form only when its provider is on (N4).
      if (hasPasswordForm(providers)) section.append(signInCard());
    }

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

  unsubscribe = subscribe(() => paint());
  paint();

  return () => {
    if (unsubscribe) unsubscribe();
  };
}