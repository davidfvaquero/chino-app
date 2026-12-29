/**
 * src/auth/session.js — the ONE owner of the saved session (`meta/syncSession`):
 * sign up, sign in, OAuth return, refresh, sign out and "is this session still
 * alive?".
 *
 * Both the entry screen and the sync engine ask this module; neither reads,
 * writes nor deletes the session key on its own (REVIEW-thermo-cuentas 11). That
 * way a future change to what signing out clears happens in one place.
 *
 *   createSession({ fetch, storage, config, now })
 *     .get() .save() .remove()
 *     .signUpWithPassword(email, password)
 *     .signInWithPassword(email, password)
 *     .adopt({ access_token, refresh_token })      (OAuth return, validated)
 *     .exchangeCode(code, verifier)                (PKCE)
 *     .refresh(session)                            (one shared renewal)
 *     .signOut()
 *     .live(session)                               (refreshed or null)
 *     .tokenExpiry(token)  .isConfigured()
 *
 * The password is sent once and discarded: it is never stored, logged, synced
 * nor backed up. No email is sent by the app ("Confirm email" is a server
 * setting, see docs/SYNC.md).
 */
import { apiBase, authHeaders } from '../sync/http.js';
import { isConfigured } from '../sync/config.js';

export const SESSION_KEY = 'syncSession';
/** Meta flag: the user chose "continue without an account" on the login gate. */
export const GUEST_KEY = 'guest';
/** Meta flag: the gate version that last forgot a guest choice. */
export const GATE_KEY = 'gateVersion';
export const GATE_VERSION = 2;

/** Expiry (ms) of a JWT access token, or null when it is not a JWT. */
export function tokenExpiry(token, now = Date.now()) {
  const part = String(token ?? '').split('.')[1];
  if (!part) return null;
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = globalThis.atob ? globalThis.atob(padded) : '';
    const { exp } = JSON.parse(json);
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function createSession({
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  storage: store,
  config,
  now = () => Date.now(),
} = {}) {
  const configured = () => isConfigured(config);
  const auth = (token) => authHeaders(config, token);

  const get = async () => (await store.get('meta', SESSION_KEY)) ?? null;
  const save = (session) => store.set('meta', SESSION_KEY, session);
  const remove = () => store.remove('meta', SESSION_KEY);

  /** POST an auth payload. Returns { ok, data } | { ok:false, ...error }. */
  async function authPost(path, payload) {
    if (!configured()) return { ok: false, reason: 'not-configured' };
    let res;
    let data;
    try {
      res = await fetchImpl(`${apiBase(config)}${path}`, {
        method: 'POST',
        headers: auth(),
        body: JSON.stringify(payload),
      });
      data = await res.json().catch(() => null);
    } catch (error) {
      return { ok: false, reason: 'offline', error };
    }
    if (!res.ok) {
      return {
        ok: false,
        reason: 'http',
        status: res.status,
        // Supabase puts the reason in `code` (newer) or `error_code`/`error`.
        code: data?.code ?? data?.error_code ?? data?.error ?? undefined,
      };
    }
    return { ok: true, data: data ?? {} };
  }

  /**
   * Creates the account. With "Confirm email" disabled Supabase returns the
   * session right away; if the project still asks for confirmation there is no
   * access_token, and we say so instead of pretending the user is signed in.
   */
  async function signUpWithPassword(email, password) {
    const result = await authPost('/auth/v1/signup', { email, password });
    if (!result.ok) return result;
    const { data } = result;
    if (!data.access_token) {
      const duplicate = data.user && Array.isArray(data.user.identities) && !data.user.identities.length;
      if (duplicate) return { ok: false, reason: 'http', status: 422, code: 'user_already_exists' };
      return { ok: false, reason: 'confirm-email' };
    }
    await save({ access_token: data.access_token, refresh_token: data.refresh_token ?? null, user: data.user ?? null, email });
    return { ok: true, user: data.user ?? null };
  }

  /** Signs in with email + password (`grant_type=password` token endpoint). */
  async function signInWithPassword(email, password) {
    const result = await authPost('/auth/v1/token?grant_type=password', { email, password });
    if (!result.ok) return result;
    const { data } = result;
    if (!data.access_token) return { ok: false, reason: 'http', status: 400 };
    await save({ access_token: data.access_token, refresh_token: data.refresh_token ?? null, user: data.user ?? null, email });
    return { ok: true, user: data.user ?? null };
  }

  /**
   * Saves a session obtained elsewhere (OAuth return). It is validated with
   * /auth/v1/user BEFORE it is stored: a token the server does not accept used
   * to be kept anyway (REVIEW-thermo-cuentas 5).
   */
  async function adopt({ access_token: accessToken, refresh_token: refreshToken = null, user = null, email = null } = {}) {
    if (!accessToken) return { ok: false, reason: 'http', status: 400 };
    const session = { access_token: accessToken, refresh_token: refreshToken, user, email };
    if (configured()) {
      try {
        const res = await fetchImpl(`${apiBase(config)}/auth/v1/user`, { headers: auth(accessToken) });
        const found = await res.json().catch(() => null);
        if (!res.ok) return { ok: false, reason: 'unauthorized', status: res.status };
        session.email = found?.email ?? email;
        // Only what the Account screen shows: id + email, not the whole profile.
        session.user = found ? { id: found.id ?? null, email: found.email ?? null } : user;
      } catch {
        /* offline: keep it, the next sync validates it; never block the app */
      }
    }
    await save(session);
    return { ok: true, user: session.user };
  }

  /**
   * PKCE return (`?code=...`). The `code_verifier` is required: without the one
   * this tab created, a code from any link is refused (REVIEW-thermo-cuentas 5).
   */
  async function exchangeCode(code, verifier) {
    if (!code || !verifier) return { ok: false, reason: 'oauth' };
    const result = await authPost('/auth/v1/token?grant_type=pkce', { auth_code: code, code_verifier: verifier });
    if (!result.ok) return result;
    const data = result.data ?? {};
    if (!data.access_token) return { ok: false, reason: 'http', status: 400 };
    return adopt({
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? null,
      user: data.user ?? null,
      email: data.user?.email ?? null,
    });
  }

  /**
   * Refreshes an expired access token. One renewal at a time: two 401s sharing
   * the same refresh_token used to race (REVIEW-thermo-cuentas 13).
   * Returns { ok:true, session } | { ok:false, reason:'offline' } (server not
   * reached: the saved session may still be alive) | { ok:false,
   * reason:'rejected' } (the server said no: the session is dead).
   */
  let renewal = null;
  function refresh(session) {
    if (!session?.refresh_token) return Promise.resolve({ ok: false, reason: 'rejected' });
    if (renewal) return renewal;
    renewal = (async () => {
      let res;
      try {
        res = await fetchImpl(`${apiBase(config)}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: auth(),
          body: JSON.stringify({ refresh_token: session.refresh_token }),
        });
      } catch {
        return { ok: false, reason: 'offline' };
      }
      if (!res.ok) return { ok: false, reason: 'rejected', status: res.status };
      const data = await res.json().catch(() => null);
      if (!data?.access_token) return { ok: false, reason: 'rejected', status: res.status };
      const next = {
        ...session,
        access_token: data.access_token,
        refresh_token: data.refresh_token ?? session.refresh_token,
      };
      await save(next);
      return { ok: true, session: next };
    })().finally(() => { renewal = null; });
    return renewal;
  }

  /** Signs out (best effort on the server) and forgets the local session. */
  async function signOut() {
    const session = await get();
    if (session?.access_token && configured()) {
      try {
        await fetchImpl(`${apiBase(config)}/auth/v1/logout`, {
          method: 'POST',
          headers: auth(session.access_token),
        });
      } catch {
        /* best effort: clearing the local session is what matters */
      }
    }
    await remove();
    // Signing out forgets the "continue without an account" choice too, so the
    // entry gate is shown again on the next open.
    await store.remove('meta', GUEST_KEY);
    // And forgets the sync bookkeeping, so the next account on this device does
    // not inherit the previous user's stamps, tombstones or pending keys.
    await store.remove('meta', 'syncState');
    return { ok: true };
  }

  /**
   * A saved session that is expired and cannot be refreshed is no session: the
   * dead token is dropped. If the server cannot be reached (offline), the
   * session is kept and the app opens without blocking.
   */
  async function live(session) {
    if (!session?.access_token) return null;
    const expiry = tokenExpiry(session.access_token, now());
    if (expiry === null || expiry > now()) return session; // valid, or not ours to judge
    const refreshed = await refresh(session);
    if (refreshed?.ok) return refreshed.session;
    if (refreshed?.reason === 'offline') return session; // keep: server unreachable
    await remove(); // expired and rejected: it is dead
    return null;
  }

  return {
    isConfigured: configured,
    get,
    save,
    remove,
    signUpWithPassword,
    signInWithPassword,
    adopt,
    adoptSession: adopt, // legacy name used by the app and the tests
    exchangeCode,
    exchangeOAuthCode: exchangeCode,
    refresh,
    refreshSession: refresh,
    signOut,
    live,
    tokenExpiry,
  };
}
