/**
 * src/sync/providers.js — the one place that lists how a user can sign in.
 *
 * A provider is a plain object:
 *   { id, kind: 'form' | 'oauth', enabled, labelKey }
 *
 * `password` is the email + password form the login screen always draws.
 * `google` is ENABLED (Google Cloud + Supabase configured by the project
 * owner, docs/SYNC.md "Activar Google"): the entry screen paints its button
 * above the email form. Flip `enabled` back to false to hide it without
 * touching the screen.
 *
 * This module is dependency-free so it can be unit-tested on its own.
 */

export const PROVIDERS = [
  { id: 'password', kind: 'form', enabled: true },
  { id: 'google', kind: 'oauth', enabled: true, labelKey: 'login.providerGoogle' },
];

/** The providers whose button the login screen must paint. */
export const enabledOAuthProviders = (providers = PROVIDERS) =>
  providers.filter((provider) => provider.enabled && provider.kind === 'oauth');

/** `{base}/auth/v1/authorize?provider=<id>&redirect_to=<app url>`. */
export function oauthAuthorizeUrl(providerId, { config, redirect }) {
  const base = String(config?.url ?? '').replace(/\/+$/, '');
  return `${base}/auth/v1/authorize?provider=${encodeURIComponent(providerId)}&redirect_to=${encodeURIComponent(redirect)}`;
}

/** Sends the browser to the provider's consent page (no request of our own). */
export function signInWithOAuth(providerId, { config, location: loc = globalThis.location } = {}) {
  const redirect = `${loc.origin}${loc.pathname}`;
  const url = oauthAuthorizeUrl(providerId, { config, redirect });
  loc.assign ? loc.assign(url) : (loc.href = url);
  return url;
}

/**
 * Recognises an OAuth return BEFORE the hash router sees it.
 *
 * The app routes live in the hash (`#/home`), so an implicit-flow return
 * (`#access_token=...&refresh_token=...`) is only distinguishable by its first
 * character: a route always starts with `/`, an OAuth hash never does. A PKCE
 * return arrives as a query param (`?code=...`), which the app never uses.
 *
 * Returns null for a normal load, or one of:
 *   { kind:'tokens', access_token, refresh_token }  (implicit flow)
 *   { kind:'code', code }                           (PKCE flow)
 *   { kind:'error', error }                         (provider said no)
 */
export function parseOAuthReturn({ hash = '', search = '' } = {}) {
  const fragment = String(hash ?? '').replace(/^#/, '');
  if (fragment && !fragment.startsWith('/')) {
    const params = new URLSearchParams(fragment);
    if (params.has('access_token')) {
      return {
        kind: 'tokens',
        access_token: params.get('access_token'),
        refresh_token: params.get('refresh_token'),
      };
    }
    if (params.has('error') || params.has('error_description')) {
      return { kind: 'error', error: params.get('error_description') || params.get('error') || 'oauth' };
    }
  }
  const query = new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  if (query.has('code')) return { kind: 'code', code: query.get('code') };
  if (query.has('error') || query.has('error_description')) {
    return { kind: 'error', error: query.get('error_description') || query.get('error') || 'oauth' };
  }
  return null;
}

/** URL without the OAuth payload; the app then routes to #/home as usual. */
export function cleanOAuthUrl(pathname = globalThis.location?.pathname ?? '/') {
  return `${pathname}#/home`;
}