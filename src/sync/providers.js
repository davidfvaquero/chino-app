/**
 * src/sync/providers.js — the one place that lists how a user can sign in.
 *
 * A provider is a plain object:
 *   { id, kind: 'form' | 'oauth', enabled, labelKey }
 *
 * `password` is the email + password form. The list below is only the DEFAULT:
 * the screens narrow it with what the server reports (`GET /auth/v1/settings`,
 * src/auth/providers-settings.js). With Email off in the dashboard the form is
 * not drawn at all (REVIEW-thermo-cuentas N4; docs/SYNC.md recommends leaving
 * Email off). With Email on, and "Confirm email" off, Supabase treats a
 * password signup's address as confirmed, so whoever registers somebody else's
 * email first would capture that person's later Google sign-in: that is why the
 * recommended setup is Google only, and why the dashboard switch, not this
 * file, is what really closes it.
 * `google` is ENABLED (Google Cloud + Supabase configured by the project
 * owner, docs/SYNC.md "Activar Google"): the entry screen paints its button
 * above the email form, unless the server reports Google off. `enabled: false`
 * here still hides a provider when the server cannot be asked.
 *
 * The OAuth button itself is drawn here too (`signInOptions`), so the entry
 * screen and #/extras/account paint one and the same component: icon + label,
 * 48 px tall, light background in both themes (Google's brand guidelines).
 * The parsing helpers below stay dependency-free so they test on their own.
 */
import { t } from '../i18n.js';
import { h } from '../dom.js';

export const PROVIDERS = [
  { id: 'password', kind: 'form', enabled: true },
  { id: 'google', kind: 'oauth', enabled: true, labelKey: 'login.providerGoogle' },
];

/** The providers whose button the login screen must paint. */
export const enabledOAuthProviders = (providers = PROVIDERS) =>
  providers.filter((provider) => provider.enabled && provider.kind === 'oauth');

/** Whether the email + password form is offered at all (N4: off without SMTP). */
export const hasPasswordForm = (providers = PROVIDERS) =>
  providers.some((provider) => provider.id === 'password' && provider.kind === 'form' && provider.enabled);

/** `{base}/auth/v1/authorize?...` with a PKCE `code_challenge` when given. */
export function oauthAuthorizeUrl(providerId, { config, redirect, challenge = null }) {
  const base = String(config?.url ?? '').replace(/\/+$/, '');
  const pkce = challenge
    ? `&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=s256`
    : '';
  return `${base}/auth/v1/authorize?provider=${encodeURIComponent(providerId)}&redirect_to=${encodeURIComponent(redirect)}${pkce}`;
}

/** Where the PKCE verifier waits for the return (same tab, survives the trip). */
export const OAUTH_VERIFIER_KEY = 'oauthVerifier';

const base64url = (bytes) =>
  globalThis.btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** 32 random bytes, base64url: the PKCE `code_verifier`. */
export function createVerifier(random = globalThis.crypto) {
  const bytes = new Uint8Array(32);
  random.getRandomValues(bytes);
  return base64url(bytes);
}

/** S256 challenge: base64url(sha256(verifier)). */
export async function challengeFor(verifier, subtle = globalThis.crypto?.subtle) {
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function rememberVerifier(verifier, store = globalThis.sessionStorage) {
  try {
    store?.setItem(OAUTH_VERIFIER_KEY, verifier);
  } catch {
    /* private mode: the sign in falls back to an error, never to the hash flow */
  }
}

/** Reads and clears the verifier: a code is only redeemed once. */
export function takeVerifier(store = globalThis.sessionStorage) {
  try {
    const value = store?.getItem(OAUTH_VERIFIER_KEY);
    store?.removeItem(OAUTH_VERIFIER_KEY);
    return typeof value === 'string' && value.length >= 32 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Sends the browser to the provider's consent page (no request of our own).
 * PKCE only: the app never accepts tokens handed over in the URL, which is what
 * let a malicious link log the user into the attacker's account
 * (REVIEW-thermo-cuentas 5).
 */
export async function signInWithOAuth(providerId, {
  config,
  location: loc = globalThis.location,
  crypto: webcrypto = globalThis.crypto,
  verifierStore = globalThis.sessionStorage,
} = {}) {
  const verifier = createVerifier(webcrypto);
  const challenge = await challengeFor(verifier, webcrypto.subtle);
  rememberVerifier(verifier, verifierStore);
  const redirect = `${loc.origin}${loc.pathname}`;
  const url = oauthAuthorizeUrl(providerId, { config, redirect, challenge });
  loc.assign ? loc.assign(url) : (loc.href = url);
  return url;
}

/**
 * Recognises an auth return (OAuth OR an email confirmation/recovery link)
 * BEFORE the hash router sees it.
 *
 * The app routes live in the hash (`#/home`). A PKCE OAuth return arrives as a
 * query param (`?code=...`). A Supabase email link arrives either as
 * `#access_token=...&refresh_token=...&type=signup|recovery` (implicit) or as
 * `?token_hash=...&type=...`. A bare `#access_token=...` with **no `type`** is
 * still ignored: any link could hand the app a token of somebody else's
 * account and the app would adopt it silently (login CSRF,
 * REVIEW-thermo-cuentas 5). The `type` makes it an email link the user just
 * asked for, and the parser only reports it — main.js decides.
 *
 * Returns null for a normal load, or one of:
 *   { kind:'tokens', accessToken, refreshToken, type }  (email link, hash)
 *   { kind:'verify', tokenHash, type }                  (email link, query)
 *   { kind:'code', code, type? }                       (PKCE flow)
 *   { kind:'error', error, type? }                     (provider said no)
 */
export function parseOAuthReturn({ hash = '', search = '' } = {}) {
  const fragment = String(hash ?? '').replace(/^#/, '');
  if (fragment && !fragment.startsWith('/')) {
    const params = new URLSearchParams(fragment);
    const type = params.get('type') || undefined;
    if (params.has('error') || params.has('error_description')) {
      return { kind: 'error', error: params.get('error_description') || params.get('error') || 'oauth', ...(type ? { type } : {}) };
    }
    if (params.get('access_token') && type) {
      return {
        kind: 'tokens',
        accessToken: params.get('access_token'),
        refreshToken: params.get('refresh_token') || null,
        type,
      };
    }
  }
  const query = new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  const type = query.get('type') || undefined;
  if (query.has('token_hash') && type) {
    return { kind: 'verify', tokenHash: query.get('token_hash'), type };
  }
  if (query.has('code')) return { kind: 'code', code: query.get('code'), ...(type ? { type } : {}) };
  if (query.has('error') || query.has('error_description')) {
    return { kind: 'error', error: query.get('error_description') || query.get('error') || 'oauth', ...(type ? { type } : {}) };
  }
  return null;
}

/** URL without the OAuth payload; `hash` = where the user started. */
export function cleanOAuthUrl(pathname = globalThis.location?.pathname ?? '/', hash = '#/home') {
  return `${pathname}${hash}`;
}

/* --------------------------------------------------------------- the button --- */

/** Official four-colour Google «G» (Google brand guidelines), inline: no request. */
const GOOGLE_PATHS = [
  ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
  ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'],
  ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
  ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
];

/** 20 px, decorative (the label says it), built as real SVG nodes. */
export function googleIcon(doc = globalThis.document) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('class', 'provider-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [fill, d] of GOOGLE_PATHS) {
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('fill', fill);
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const STYLE_ID = 'provider-style';
const CSS = `
.provider-list { display: flex; flex-direction: column; gap: 0.5rem; }
.provider-button { display: flex; align-items: center; justify-content: center; gap: 0.6rem;
  width: 100%; min-height: 48px; padding: 0 1rem; border: 1.5px solid var(--edge);
  border-radius: var(--radius); background: #fff; color: #1f1f1f; font: inherit;
  font-weight: 600; cursor: pointer; }
.provider-button:hover { background: #f1f3f4; }
.provider-button:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.provider-button svg { flex: 0 0 auto; }
.provider-or { display: flex; align-items: center; gap: 0.75rem; margin: 0; color: var(--ink-soft);
  font-size: var(--fs-sm); }
.provider-or::before, .provider-or::after { content: ""; flex: 1 1 0; height: 1px; background: var(--line); }
`;

function ensureStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/** Remembers where an OAuth round trip started (same tab, survives the redirect). */
export const OAUTH_RETURN_KEY = 'oauthReturn';

export function rememberOAuthReturn(hash, store = globalThis.localStorage) {
  try {
    store?.setItem(OAUTH_RETURN_KEY, hash);
  } catch {
    /* private mode: fall back to #/home */
  }
}

/** Reads and clears that target: a route hash, '#/home' when unknown. */
export function takeOAuthReturn(store = globalThis.localStorage) {
  try {
    const value = store?.getItem(OAUTH_RETURN_KEY);
    store?.removeItem(OAUTH_RETURN_KEY);
    return typeof value === 'string' && value.startsWith('#/') ? value : '#/home';
  } catch {
    return '#/home';
  }
}

/** One provider button: left icon, translated label, 48 px target. */
export function providerButton(provider, { config, returnTo = '#/home' } = {}) {
  const button = h('button', {
    type: 'button',
    class: 'provider-button',
    'data-provider': provider.id,
    onclick: async () => {
      rememberOAuthReturn(returnTo);
      await signInWithOAuth(provider.id, { config });
    },
  });
  if (provider.id === 'google') button.append(googleIcon());
  button.append(globalThis.document.createTextNode(t(provider.labelKey)));
  return button;
}

/**
 * The whole sign-in block: provider buttons plus the «or» separator when an
 * email form follows (`withForm`), or [] when no OAuth provider is enabled.
 * Identical on the entry screen and in #/extras/account.
 */
export function signInOptions(providers = PROVIDERS, { config, returnTo = '#/home', withForm = true } = {}) {
  ensureStyles();
  const oauth = enabledOAuthProviders(providers);
  if (!oauth.length) return [];
  const buttons = h('div', { class: 'provider-list' }, ...oauth.map((provider) => providerButton(provider, { config, returnTo })));
  return withForm ? [buttons, h('p', { class: 'provider-or', text: t('login.or') })] : [buttons];
}