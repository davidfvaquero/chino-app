/**
 * src/sync/transport.js — one authenticated request, with a single token
 * renewal when the access token has expired. It knows nothing about the sync
 * algorithm: it asks the session module and retries once.
 */
import { apiBase, authHeaders } from './http.js';

/**
 * createTransport({ fetch, config, session })
 *   .authed(url, options) -> { ok:true, response } | { ok:false, reason }
 * Never throws on 401/expiry; a network error still propagates to the caller's
 * try/catch (the engine reports it as 'offline').
 */
export function createTransport({
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  config,
  session,
} = {}) {
  async function authed(url, options = {}) {
    const current = await session.get();
    if (!current?.access_token) return { ok: false, reason: 'not-signed-in' };
    const send = (token) =>
      fetchImpl(url, {
        ...options,
        headers: { ...authHeaders(config, token), ...(options.headers ?? {}) },
      });
    let res = await send(current.access_token);
    if (res.status === 401) {
      const refreshed = await session.refresh(current);
      // A renewal that failed because of the NETWORK is not a dead session
      // (REVIEW-thermo-cuentas 13): say offline, do not sign the user out.
      if (!refreshed.ok) return { ok: false, reason: refreshed.reason === 'offline' ? 'offline' : 'unauthorized', response: res };
      res = await send(refreshed.session.access_token);
    }
    return { ok: true, response: res };
  }

  return { authed, base: () => apiBase(config) };
}
