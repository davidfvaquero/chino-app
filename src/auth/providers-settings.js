/**
 * src/auth/providers-settings.js — which sign-in providers the SERVER offers.
 *
 * The dashboard, not this repo, decides whether Email and Google are on. The
 * public `GET {url}/auth/v1/settings` endpoint answers it with the `apikey`
 * header only (no session, no admin key) and the entry screen and
 * #/extras/account read `external.email` / `external.google` from it:
 *
 *   { email: false }: the email form is not drawn at all (no sign in, no
 *   create account, no "if you forget your password" note). Only Google and
 *   "continue without an account" are left. This is the recommended setup
 *   (docs/SYNC.md): with Email on and "Confirm email" off, anybody could
 *   pre-register somebody else's address and capture their Google sign-in.
 *   { google: false }: the Google button is not drawn.
 *   No answer (offline, HTTP error, 4 s timeout): the static list in
 *   src/sync/providers.js is used untouched, so the screen looks as it did
 *   before this file existed.
 *
 * Asked ONCE per browser session: the answer is kept in sessionStorage and the
 * in-flight promise is shared, so opening the gate and then Account never
 * repeats the request. A failure is remembered for the page session too (no
 * request storm) and is retried after a reload.
 */
import { apiBase } from '../sync/http.js';
import { isConfigured, SYNC_CONFIG } from '../sync/config.js';
import { PROVIDERS } from '../sync/providers.js';

/** Give up (and keep the static list) after this long. */
export const AUTH_SETTINGS_TIMEOUT = 4000;
/** sessionStorage key; the answer dies with the tab. */
export const AUTH_SETTINGS_KEY = 'authProviderSettings';
/** Sentinel the timeout race resolves with (a Response is never this symbol). */
const TIMEOUT = Symbol('auth-settings-timeout');

/**
 * `{ email, google }` from the response body, or null when it does not say
 * anything about providers. A provider missing from `external` counts as on.
 */
export function parseAuthSettings(data) {
  const external = data?.external;
  if (!external || typeof external !== 'object') return null;
  const hasEmail = typeof external.email === 'boolean';
  const hasGoogle = typeof external.google === 'boolean';
  if (!hasEmail && !hasGoogle) return null;
  return {
    email: hasEmail ? external.email : true,
    google: hasGoogle ? external.google : true,
  };
}

/** The static provider list narrowed by what the server reported. */
export function applyAuthSettings(providers = PROVIDERS, settings = null) {
  if (!settings) return providers;
  return providers.map((provider) => {
    if (provider.kind === 'form' && provider.id === 'password') {
      return { ...provider, enabled: settings.email !== false };
    }
    if (provider.kind === 'oauth' && provider.id === 'google') {
      return { ...provider, enabled: settings.google !== false };
    }
    return provider;
  });
}

/** sessionStorage when the browser has one; tests inject their own. */
function sessionStore() {
  try {
    const store = globalThis.sessionStorage;
    return store
      ? {
        get: () => store.getItem(AUTH_SETTINGS_KEY),
        set: (value) => store.setItem(AUTH_SETTINGS_KEY, value),
      }
      : null;
  } catch {
    return null; // private mode with storage blocked: ask once per page
  }
}

function readCache(store) {
  try {
    const raw = store?.get?.();
    if (!raw) return null;
    return parseAuthSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeCache(store, settings) {
  try {
    store?.set?.(JSON.stringify({ external: { email: settings.email, google: settings.google } }));
  } catch {
    /* full or blocked storage: the in-memory answer is enough */
  }
}

/** One GET, raced against the timeout; nothing throws. */
async function request({ fetchImpl, config, timeoutMs }) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
  });
  try {
    const call = Promise.resolve()
      .then(() => fetchImpl(`${apiBase(config)}/auth/v1/settings`, {
        headers: { apikey: config.anonKey },
        signal: controller?.signal,
      }))
      .catch(() => null);
    const response = await Promise.race([call, timeout]);
    if (!response || response === TIMEOUT || !response.ok) return null;
    const data = await response.json().catch(() => null);
    return parseAuthSettings(data);
  } finally {
    clearTimeout(timer);
    controller?.abort();
  }
}

/**
 * createAuthSettings({ fetch, config, timeoutMs, store })
 *   .get()     -> Promise<{ email, google } | null>   (cached; one request)
 *   .forget()  -> drops the cached answer (tests)
 */
export function createAuthSettings({
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  config = SYNC_CONFIG,
  timeoutMs = AUTH_SETTINGS_TIMEOUT,
  store = sessionStore(),
} = {}) {
  let pending = null;
  let settled = false;
  let answer = null;

  async function get() {
    if (!isConfigured(config)) return null;
    if (settled) return answer;
    if (pending) return pending;
    answer = readCache(store);
    if (answer) {
      settled = true;
      return answer;
    }
    pending = request({ fetchImpl, config, timeoutMs }).then((value) => {
      answer = value;
      settled = true;
      pending = null;
      if (value) writeCache(store, value);
      return value;
    });
    return pending;
  }

  return {
    get,
    forget() {
      settled = false;
      pending = null;
      answer = null;
    },
  };
}

/** Shared by the entry gate and #/extras/account: one request per session. */
export const authSettings = createAuthSettings();
export const getAuthSettings = () => authSettings;
