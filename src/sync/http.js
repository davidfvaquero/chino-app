/**
 * src/sync/http.js — the two things every Supabase request shares: the base URL
 * and the headers (the publishable key only travels in `apikey`; `Authorization`
 * carries the USER's token once there is a session).
 */

/** Project URL without its trailing slash. */
export const apiBase = (config) => String(config?.url ?? '').replace(/\/+$/, '');

/** `apikey` + JSON content type, plus the user token when there is one. */
export const authHeaders = (config, token) => ({
  apikey: config?.anonKey,
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
