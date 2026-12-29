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
 *     .adopt({ access_token, refresh_token })      (OAuth/email return, validated)
 *     .verifyTokenHash({ type, token_hash })       (email link, ?token_hash=)
 *     .exchangeCode(code, verifier)                (PKCE)
 *     .resendSignup(email)                         (POST /auth/v1/resend)
 *     .recover(email, redirectTo)                  (POST /auth/v1/recover)
 *     .updatePassword(password)                    (PUT /auth/v1/user)
 *     .getUser()                                   (GET /auth/v1/user, identities)
 *     .refresh(session)                            (one shared renewal)
 *     .signOut()
 *     .live(session)                               (refreshed or null)
 *     .tokenExpiry(token)  .isConfigured()
 *
 * The password is sent once and discarded: it is never stored, logged, synced
 * nor backed up. The confirmation/recovery emails are sent by Supabase, never
 * by the app; the app only asks for them (docs/SYNC.md).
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

/** Provider ids linked to this account, e.g. ['email', 'google'] (deduped). */
export function linkedProviders(user) {
  const list = Array.isArray(user?.identities) ? user.identities : [];
  return [...new Set(list.map((identity) => identity?.provider).filter(Boolean))];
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

  /** GoTrue sends `{ code: <HTTP status>, error_code: 'reason', msg }`: the reason is the string, `code` is a number. */
  const errorCode = (data) => [data?.error_code, data?.code, data?.error].find((value) => typeof value === 'string');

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
      return { ok: false, reason: 'http', status: res.status, code: errorCode(data) };
    }
    return { ok: true, data: data ?? {} };
  }

  /**
   * Authenticated request with the saved session (GET/PUT /auth/v1/user,
   * logout). Same error shape as authPost. Never throws.
   */
  async function authedRequest(path, { method = 'GET', body } = {}) {
    if (!configured()) return { ok: false, reason: 'not-configured' };
    const session = await get();
    if (!session?.access_token) return { ok: false, reason: 'not-signed-in' };
    let res;
    let data;
    try {
      res = await fetchImpl(`${apiBase(config)}${path}`, {
        method,
        headers: auth(session.access_token),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      data = await res.json().catch(() => null);
    } catch (error) {
      return { ok: false, reason: 'offline', error };
    }
    if (!res.ok) return { ok: false, reason: 'http', status: res.status, code: errorCode(data) };
    return { ok: true, data: data ?? {} };
  }

  /**
   * Creates the account. With "Confirm email" off Supabase returns the session
   * right away. With it on (the verified-email setup, docs/SYNC.md) there is no
   * access_token and the address still has `email_confirmed_at: null`: we
   * answer `confirm-email` (with the address, so the screen can say «we sent
   * you a link to …») instead of pretending the user is signed in.
   */
  async function signUpWithPassword(email, password) {
    const result = await authPost('/auth/v1/signup', { email, password });
    if (!result.ok) return result;
    const { data } = result;
    if (!data.access_token) {
      const duplicate = data.user && Array.isArray(data.user.identities) && !data.user.identities.length;
      if (duplicate) return { ok: false, reason: 'http', status: 422, code: 'user_already_exists' };
      return { ok: false, reason: 'confirm-email', email: data.user?.email ?? email, user: data.user ?? null };
    }
    await save({ access_token: data.access_token, refresh_token: data.refresh_token ?? null, user: data.user ?? null, email });
    return { ok: true, user: data.user ?? null };
  }

  /**
   * Signs in with email + password (`grant_type=password` token endpoint).
   * An unconfirmed address answers `email_not_confirmed` (HTTP 400): we turn
   * that into `confirm-email` so the screen offers «Resend» instead of
   * «wrong email or password».
   */
  async function signInWithPassword(email, password) {
    const result = await authPost('/auth/v1/token?grant_type=password', { email, password });
    if (!result.ok) {
      if (result.code === 'email_not_confirmed') {
        return { ...result, reason: 'confirm-email', email };
      }
      return result;
    }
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
   * Confirmation / recovery link that carries `?token_hash=...&type=...`
   * (Supabase's recommended email link shape): the server redeems it and
   * answers a session, which is validated and saved like any other.
   */
  async function verifyTokenHash({ type, token_hash: tokenHash } = {}) {
    if (!type || !tokenHash) return { ok: false, reason: 'http', status: 400 };
    const result = await authPost('/auth/v1/verify', { type, token_hash: tokenHash });
    if (!result.ok) return result;
    const { data = {} } = result;
    if (!data.access_token) return { ok: false, reason: 'http', status: 400 };
    const adopted = await adopt({
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? null,
      user: data.user ?? null,
      email: data.user?.email ?? null,
    });
    return { ...adopted, type };
  }

  /** Asks Supabase to send the signup confirmation link again. */
  async function resendSignup(email, { type = 'signup' } = {}) {
    if (!email) return { ok: false, reason: 'http', status: 422, code: 'validation_failed' };
    return authPost('/auth/v1/resend', { type, email });
  }

  /**
   * Asks for a password-recovery email. The answer does not say whether the
   * account exists: it is 200 either way (docs/SYNC.md). `redirect_to` is the
   * app URL the link comes back to.
   */
  async function recover(email, redirectTo = undefined) {
    if (!email) return { ok: false, reason: 'http', status: 422, code: 'validation_failed' };
    const loc = globalThis.location;
    const redirect = redirectTo ?? (loc ? `${loc.origin}${loc.pathname}` : null);
    const query = redirect ? `?redirect_to=${encodeURIComponent(redirect)}` : '';
    return authPost(`/auth/v1/recover${query}`, { email });
  }

  /** Sets/replaces the password of the signed-in user (recovery, add, change). */
  async function updatePassword(password) {
    const result = await authedRequest('/auth/v1/user', { method: 'PUT', body: { password } });
    if (!result.ok) return result;
    return { ok: true, user: result.data ?? null, providers: linkedProviders(result.data) };
  }

  /** The current user as the server sees it (identities included). */
  async function getUser() {
    const result = await authedRequest('/auth/v1/user');
    if (!result.ok) return result;
    return { ok: true, user: result.data ?? {}, providers: linkedProviders(result.data) };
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
    // entry gate is shown again on the next open. The sync bookkeeping is NOT
    // this module's business: `sync.signOut` resets it under its own lock.
    await store.remove('meta', GUEST_KEY);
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
    verifyTokenHash,
    resendSignup,
    resendConfirmation: resendSignup, // older name used by the Account screen
    recover,
    requestPasswordRecovery: recover,
    updatePassword,
    getUser,
    refresh,
    refreshSession: refresh,
    signOut,
    live,
    tokenExpiry,
  };
}
