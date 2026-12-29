/**
 * src/sync/client.js — optional cross-device sync over Supabase's REST API with
 * plain `fetch` (no SDK, no npm dependency). This file is only the ENGINE: the
 * pending-key queue and the pull/push merge. Sign-in and the saved session live
 * in src/auth/session.js, the authenticated request in src/sync/transport.js and
 * the merge rules in src/sync/merge.js (REVIEW-thermo-cuentas 11).
 *
 * Everything is opt-in: with src/sync/config.js empty, every entry point
 * returns { ok:false, reason:'not-configured' } BEFORE calling `fetch`, so the
 * app stays 100% local and makes zero sync requests.
 *
 * Model
 *  - Stores synced: srs, progress, gamification, settings (never `meta`).
 *  - Server table `sync_blobs(user_id, store, key, value jsonb, updated_at,
 *    deleted)` with Row Level Security (deploy/supabase-schema.sql). `user_id`
 *    defaults to auth.uid() server-side, so a client can only ever touch its
 *    own rows.
 *  - Push = only the keys with a pending local change (state.queue), the keys
 *    this device never uploaded, and the stamped keys the server lost. A key
 *    this device did not touch is never sent, so a stale device cannot
 *    overwrite newer work and mobile data is not spent re-uploading everything
 *    (REVIEW-thermo-cuentas 8, N3).
 *  - Pull = every remote row, paged (Supabase returns at most 1000 per request),
 *    merged per key (src/sync/merge.js) and applied locally.
 *  - A key with an unsynced local change wins the merge: the user's last action
 *    on this device beats the remote copy whatever the two clocks say
 *    (REVIEW-thermo-cuentas 2).
 *
 * createSync({ fetch, storage, now, config }) binds every dependency so the
 * whole client is testable with a fake fetch and an in-memory storage.
 */
import storage, { onWrite } from '../storage.js';
import { SYNC_CONFIG, isConfigured } from './config.js';
import { SYNC_STORES, mergeAll } from './merge.js';
import { isSecret } from '../secrets.js';
import { apiBase } from './http.js';
import { createSession, SESSION_KEY, GUEST_KEY } from '../auth/session.js';
import { createTransport } from './transport.js';

export { SYNC_STORES, SESSION_KEY, GUEST_KEY };

export const STATE_KEY = 'syncState';
export const TABLE = 'sync_blobs';
/** Separator for the internal "store<SEP>key" index. Cannot appear in a key. */
export const SEP = '\u0000';

const idOf = (store, key) => `${store}${SEP}${key}`;
const emptyState = () => ({ updatedAt: {}, deleted: {}, lastSync: null, queue: [] });
const NOT_CONFIGURED = { ok: false, reason: 'not-configured' };

/**
 * JSON with object keys sorted. The server stores `value` as Postgres `jsonb`,
 * which does NOT keep key order, so a plain `JSON.stringify` would call every
 * pulled row different and re-upload it on every sync.
 */
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

/**
 * The queue is the set of keys with an unsynced local change (REVIEW-
 * thermo-cuentas 8): ids only, no values — the value is read from the store
 * when it is sent. Older builds queued whole values; those are folded into ids.
 */
const normalizeState = (state) => ({
  ...emptyState(),
  ...(state ?? {}),
  updatedAt: state?.updatedAt ?? {},
  deleted: state?.deleted ?? {},
  queue: [...new Set(
    (Array.isArray(state?.queue) ? state.queue : [])
      .map((item) => (typeof item === 'string' ? item : idOf(item?.store, item?.key)))
      .filter(Boolean),
  )],
});

export function createSync({
  // Resolve fetch at call time so a patched global fetch (tests) or a late
  // polyfill applies to the app-wide instance too.
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  storage: store = storage,
  now = () => Date.now(),
  config = SYNC_CONFIG,
  // Web Locks serialise the syncState read-modify-write across tabs (N2). Node
  // has none; tests pass a fake. Without it the promise chain below only
  // serialises the work inside one tab.
  locks = globalThis.navigator?.locks ?? null,
} = {}) {
  const session = createSession({ fetch: fetchImpl, storage: store, config, now });
  const { authed: authedFetch } = createTransport({ fetch: fetchImpl, config, session });

  /**
   * Every read-modify-write of `syncState` for THIS tab runs through this one
   * promise chain, so two concurrent enqueue/push/pull calls can never load the
   * same state and save over each other's change (docs/REVIEW-2.md I17).
   */
  let stateChain = Promise.resolve();
  const runOnce = (fn) => {
    const run = stateChain.then(async () => {
      const state = await loadState();
      const out = await fn(state);
      await saveState(state);
      return out;
    });
    // Keep the chain alive even if this step rejects.
    stateChain = run.then(() => undefined, () => undefined);
    return run;
  };
  /**
   * ...and with `navigator.locks` the chain also covers every other tab: two
   * tabs share `meta/syncState`, and a lost enqueue used to be a change that
   * never reached the server (REVIEW-thermo-cuentas N2). Same name on every
   * tab, so the browser queues them.
   */
  const mutate = (fn) => (locks?.request
    ? locks.request('chino-sync-state', () => runOnce(fn))
    : runOnce(fn));
  /** Debounced push after a local write (I17): one sync a few seconds later. */
  let pushTimer = null;
  const PUSH_DEBOUNCE_MS = 5000;
  function schedulePush() {
    if (!configured() || typeof setTimeout !== 'function') return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      syncNow().catch(() => {});
    }, PUSH_DEBOUNCE_MS);
    // Do not let the debounce timer keep a Node process (tests) alive.
    pushTimer?.unref?.();
  }

  const configured = () => isConfigured(config);
  const base = () => apiBase(config);

  const loadState = async () => normalizeState(await store.get('meta', STATE_KEY));
  const saveState = (state) => store.set('meta', STATE_KEY, state);
  const getSession = () => session.get();

  /** Local records of the synced stores (+ tombstones). `stamp` fills in
   * updated_at for keys never written since sync was enabled. */
  async function collectLocal(state, stamp = false) {
    const out = [];
    for (const name of SYNC_STORES) {
      for (const { key, value } of await store.list(name)) {
        // Secrets (e.g. the legacy OpenRouter key in `settings`) never sync.
        if (isSecret(name, key)) continue;
        const id = idOf(name, key);
        let updated = state.updatedAt[id] ?? 0;
        if (stamp && updated === 0) {
          updated = now();
          state.updatedAt[id] = updated;
        }
        delete state.deleted[id];
        out.push({ store: name, key, value, updated_at: updated, deleted: false });
      }
    }
    for (const [id, updated] of Object.entries(state.deleted)) {
      const [name, key] = id.split(SEP);
      if (!SYNC_STORES.includes(name) || state.updatedAt[id] !== undefined) continue;
      out.push({ store: name, key, value: null, updated_at: updated, deleted: true });
    }
    return out;
  }

  // ---- sync -------------------------------------------------------------

  /**
   * Uploads ONLY the keys with an unsynced local change (plus the keys this
   * device never uploaded: first sign-in, or studied while signed out). Sending
   * the whole state on every sync ate mobile data and the free Supabase plan
   * (REVIEW-thermo-cuentas 8). Never throws. Returns `refused`: rows the server
   * kept a newer copy of, so `syncNow` can run another pull+push pass
   * (REVIEW-thermo-cuentas-ronda-3 M8).
   */
  async function push() {
    if (!configured()) return NOT_CONFIGURED;
    const current = await getSession();
    if (!current?.access_token) return { ok: false, reason: 'not-signed-in' };

    let pushed = 0;
    let refused = 0;
    // 1. Prepare the batch inside the state chain (fast, no network). The stamp
    //    sent per id is remembered so a write that lands while the request is in
    //    flight is not dequeued (REVIEW-2 I17).
    const prepared = await mutate(async (state) => {
      const dirty = new Set(state.queue);
      const rows = [];
      const sent = new Map();
      for (const name of SYNC_STORES) {
        for (const { key, value } of await store.list(name)) {
          if (isSecret(name, key)) continue;
          const id = idOf(name, key);
          const known = state.updatedAt[id] ?? 0;
          // Already synced and untouched here: not ours to send.
          if (known && !dirty.has(id)) continue;
          const at = known || now();
          state.updatedAt[id] = at;
          delete state.deleted[id];
          sent.set(id, { at, value, deleted: false });
          rows.push({ store: name, key, value, deleted: false, updated_at: new Date(at).toISOString() });
        }
      }
      for (const id of dirty) {
        const at = state.deleted[id];
        if (at == null || sent.has(id)) continue;
        const [name, key] = id.split(SEP);
        // A tombstone carries no value, so even a secret key is sent: the row
        // an older build uploaded must be deleted from the server.
        if (!SYNC_STORES.includes(name)) continue;
        sent.set(id, { at, value: null, deleted: true });
        rows.push({ store: name, key, value: null, deleted: true, updated_at: new Date(at).toISOString() });
      }
      return { rows, sent };
    });

    if (prepared.rows.length) {
      // 2. The request goes OUTSIDE the state chain: a local write (enqueue) must
      //    never wait for the network (REVIEW-3 I12). `return=representation` makes
      //    the server send back the stored rows, whose updated_at is already capped.
      let saved = null;
      try {
        const response = await authedFetch(`${base()}/rest/v1/${TABLE}`, {
          method: 'POST',
          headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
          body: JSON.stringify(prepared.rows),
        });
        if (!response.ok) return response;
        if (!response.response.ok) return { ok: false, reason: 'http', status: response.response.status };
        saved = await response.response.json().catch(() => null);
      } catch (error) {
        return { ok: false, reason: 'offline', error };
      }

      // 3. Dequeue the ids the server accepted with the stamp we sent. A row it
      //    refused because it stores a newer one stays queued: the next pull
      //    merges it and the next push sends the merged winner. Re-stamping and
      //    re-sending the same local value here used to overwrite the other
      //    device's points/reviews without merging (REVIEW-thermo-cuentas N1).
      const refusedNow = await mutate(async (state) => {
        if (!Array.isArray(saved)) {
          // No representation (a proxy that drops it): assume everything landed.
          state.queue = state.queue.filter((id) => !prepared.sent.has(id));
          return 0;
        }
        const returned = new Map();
        for (const row of saved) {
          if (!row || row.store == null || row.key == null) continue;
          returned.set(idOf(row.store, row.key), {
            at: row.updated_at ? Date.parse(row.updated_at) : 0,
            value: row.value,
            deleted: Boolean(row.deleted),
          });
        }
        let left = 0;
        for (const [id, original] of prepared.sent) {
          const back = returned.get(id);
          // Rewritten while the request was in flight: keep it queued.
          if (state.updatedAt[id] !== original.at) continue;
          const same = back &&
            back.deleted === original.deleted &&
            canonical(back.value ?? null) === canonical(original.value ?? null);
          if (same) {
            state.queue = state.queue.filter((item) => item !== id);
            // Adopt the server stamp only when it pulled ours back (clock cap),
            // so a skewed clock cannot keep pushing a future timestamp.
            if (back.at && back.at < original.at) state.updatedAt[id] = back.at;
          } else {
            left += 1;
          }
        }
        return left;
      });
      pushed += prepared.rows.length;
      refused = refusedNow;
    }

    await mutate(async (state) => { state.lastSync = now(); });
    return { ok: true, pushed, refused };
  }

  /**
   * Fetches the remote rows, merges and applies the winners locally.
   * PostgREST/Supabase returns at most `max_rows` (1000 by default) per request,
   * so the pull pages until a short page arrives: a device with more than 1000
   * rows used to receive an arbitrary third of them, silently
   * (REVIEW-thermo-cuentas 7).
   */
  async function pull() {
    if (!configured()) return NOT_CONFIGURED;

    const PAGE = 1000;
    let remote = [];
    try {
      for (let from = 0; ; from += PAGE) {
        const sent = await authedFetch(
          `${base()}/rest/v1/${TABLE}?select=store,key,value,updated_at,deleted&order=store.asc,key.asc&limit=${PAGE}&offset=${from}`,
        );
        if (!sent.ok) return sent;
        if (!sent.response.ok) return { ok: false, reason: 'http', status: sent.response.status };
        const raw = await sent.response.json();
        const page = Array.isArray(raw) ? raw : [];
        remote = remote.concat(page);
        if (page.length < PAGE) break;
      }
    } catch (error) {
      return { ok: false, reason: 'offline', error };
    }

    const localById = new Map();
    const remoteById = new Map();

    const rows = remote
      .filter((row) => SYNC_STORES.includes(row?.store))
      .filter((row) => !isSecret(row.store, row.key))
      .map((row) => ({
        store: row.store,
        key: row.key,
        value: row.value,
        updated_at: row.updated_at ? Date.parse(row.updated_at) : 0,
        deleted: Boolean(row.deleted),
      }));
    for (const row of rows) remoteById.set(idOf(row.store, row.key), row);

    // 1. Snapshot the local state and decide the winners (no storage writes yet).
    const plan = await mutate(async (state) => {
      const dirty = new Set(state.queue);
      const local = await collectLocal(state);
      for (const record of local) localById.set(idOf(record.store, record.key), record);
      return { dirty, merged: mergeAll(local, rows, { dirty }) };
    });

    // 2. Apply the winners OUTSIDE the state chain, so a write made by the user
    //    while this loop runs can be queued instead of deadlocking (finding 3).
    const results = [];
    let applied = 0;
    for (const record of plan.merged) {
      const id = idOf(record.store, record.key);
      const previous = localById.get(id);
      const remoteRow = remoteById.get(id);
      // Only-local record: nothing pulled. push() sends it (it has no server
      // stamp yet); stamping it here would make it look already synced.
      if (!remoteRow) continue;

      // Someone studied while this pull was applying rows: that write is newer
      // than the snapshot this merge came from. Keep it (and keep it queued)
      // instead of writing stale remote data over it (REVIEW-thermo-cuentas 3).
      const live = await store.get(record.store, record.key);
      const seen = previous && !previous.deleted ? previous.value : undefined;
      if (canonical(live) !== canonical(seen)) continue;

      const changed = record.deleted
        ? Boolean(previous)
        : !previous || canonical(previous.value) !== canonical(record.value);
      if (record.deleted) await store.remove(record.store, record.key, { origin: 'sync' });
      else if (changed) await store.set(record.store, record.key, record.value, { origin: 'sync' });
      if (changed) applied += 1;
      results.push({ record, previous, remoteRow });
    }

    // 3. Record what was applied: stamps and the keys that must still be sent.
    return mutate(async (state) => {
      // Signed out while this pull was applying rows: the stamps and deletions
      // below belong to the previous account and would look already-synced to
      // the next one. Follow M1 and write nothing (REVIEW-thermo-cuentas-ronda-3
      // M7).
      if (!(await getSession())?.access_token) return { ok: false, reason: 'not-signed-in' };
      for (const { record, previous, remoteRow } of results) {
        const id = idOf(record.store, record.key);
        const drop = () => { state.queue = state.queue.filter((item) => item !== id); };
        if (record.deleted) {
          delete state.updatedAt[id];
          state.deleted[id] = record.updated_at;
          // Only drop the pending tombstone when the remote one is what won.
          if (remoteRow?.deleted) drop();
          continue;
        }
        // If our copy won but the server row is NEWER (e.g. an srs card with
        // more reviews and an older clock), restamp past it so the next push is
        // not dropped by the keep-newer trigger (docs/REVIEW-2.md I17).
        let stamp = record.updated_at === 0 ? now() : record.updated_at;
        if (previous && remoteRow && record.updated_at < remoteRow.updated_at) {
          stamp = Math.max(now(), remoteRow.updated_at + 1);
        }
        state.updatedAt[id] = stamp;
        delete state.deleted[id];
        // The winning value differs from what the server holds (a semantic
        // union of points/lists, more reviews on this side, or our value above
        // a newer server row): it has to go back up. Before, only a key that
        // was already queued was re-sent, so a merged winner stayed on this
        // device and the two sides diverged for good (REVIEW-thermo-cuentas N1).
        const same = canonical(record.value) === canonical(remoteRow.value);
        if (same) drop();
        else if (!state.queue.includes(id)) state.queue.push(id);
      }

      // The server can lose rows (another device's "delete server copy", a
      // Supabase restore, a manual delete). A key this device already stamped
      // but the server no longer has would never be sent again, so a new device
      // came in empty (REVIEW-thermo-cuentas N3). Queue those keys now.
      const local = await collectLocal(state);
      const queued = new Set(state.queue);
      for (const record of local) {
        const id = idOf(record.store, record.key);
        if (remoteById.has(id) || !state.updatedAt[id] || queued.has(id)) continue;
        state.queue.push(id);
        queued.add(id);
      }
      // A non-secret tombstone whose server row is gone has nothing to delete:
      // drop it instead of uploading a pointless row, and drop its queue entry
      // too — push() skips a deleted key, so it would sit there forever showing
      // "1 change waiting" on the Account screen (REVIEW-thermo-cuentas-ronda-3
      // M6). Secret tombstones stay queued (their rows never appear in
      // `remoteById`).
      for (const id of Object.keys(state.deleted)) {
        const [name, key] = id.split(SEP);
        if (isSecret(name, key) || remoteById.has(id)) continue;
        delete state.deleted[id];
        state.queue = state.queue.filter((item) => item !== id);
      }
      state.lastSync = now();
      return { ok: true, applied, total: plan.merged.length };
    });
  }

  /**
   * Pull remote changes and merge them locally, THEN push the merged state.
   * Pull-first is what stops a device with an old local copy from overwriting a
   * newer remote row on every sync.
   *
   * Only one run at a time: boot, the debounce timer, coming back to the
   * foreground, the network returning and the button used to fire several full
   * syncs at once. A request made while one is running is remembered and runs
   * once when it ends (REVIEW-thermo-cuentas 8).
   */
  let inFlight = null;
  let again = false;
  // ponytail: 3 passes is the ceiling; each refused row is merged by the pull
  // before the next push, so a 4th would only repeat a hopeless row.
  const MAX_PASSES = 3;
  function syncNow() {
    if (inFlight) {
      again = true;
      return inFlight;
    }
    inFlight = (async () => {
      let result;
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        again = false;
        const pulled = await pull();
        if (!pulled.ok) { result = pulled; break; }
        const pushed = await push();
        if (!pushed.ok) { result = pushed; break; }
        result = { ok: true, pulled: pulled.applied, pushed: pushed.pushed };
        // A row the server refused stays queued: pulling again merges the row
        // it kept and the next push sends the merged winner (N1). `again` is a
        // request that arrived while this run was going.
        if (!again && !pushed.refused) break;
      }
      return result;
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  /**
   * True when the sync server answers. Never throws; a down/unreachable server
   * is just { ok:false } so the Account screen can say the local copy is safe.
   */
  async function ping({ timeoutMs = 4000 } = {}) {
    if (!configured()) return NOT_CONFIGURED;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
    try {
      const res = await fetchImpl(`${base()}/auth/v1/health`, {
        headers: { apikey: config.anonKey },
        ...(controller ? { signal: controller.signal } : {}),
      });
      return res.ok ? { ok: true } : { ok: false, reason: 'http', status: res.status };
    } catch (error) {
      return { ok: false, reason: 'offline', error };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Drops a leftover queue when there is no session (REVIEW-app-chino I1):
   * entries queued while signed out can never be sent, and push() collects the
   * keys this device never uploaded anyway, so nothing is lost.
   */
  async function pruneQueue() {
    const current = await getSession();
    if (current?.access_token) return { ok: true, cleared: 0 };
    const state = await loadState();
    const cleared = state.queue?.length ?? 0;
    if (cleared) await mutate((s) => { s.queue = []; });
    return { ok: true, cleared };
  }

  /** Records a local write in the offline queue (called by the write hook). */
  async function enqueue(change) {
    if (!configured()) return NOT_CONFIGURED;
    if (!SYNC_STORES.includes(change?.store)) return { ok: false, reason: 'store-not-synced' };
    // Without a session the queue can never be sent (I1): only synced users queue.
    if (!(await getSession())?.access_token) return { ok: false, reason: 'not-signed-in' };
    const pending = await mutate((state) => {
      const id = idOf(change.store, change.key);
      state.updatedAt[id] = now();
      delete state.deleted[id];
      if (!state.queue.includes(id)) state.queue.push(id);
      return state.queue.length;
    });
    schedulePush();
    return { ok: true, pending };
  }

  /** Records a local deletion (tombstone) so it propagates to other devices. */
  async function enqueueDelete(name, key) {
    if (!configured()) return NOT_CONFIGURED;
    if (!SYNC_STORES.includes(name)) return { ok: false, reason: 'store-not-synced' };
    if (!(await getSession())?.access_token) return { ok: false, reason: 'not-signed-in' };
    const pending = await mutate((state) => {
      const id = idOf(name, key);
      delete state.updatedAt[id];
      state.deleted[id] = now();
      if (!state.queue.includes(id)) state.queue.push(id);
      return state.queue.length;
    });
    schedulePush();
    return { ok: true, pending };
  }

  /**
   * Signs out: resets the sync bookkeeping inside `mutate` (so a push still in
   * flight cannot save the previous account's stamps after this) and then
   * forgets the session. The session module no longer knows about `syncState`
   * (REVIEW-thermo-cuentas M1).
   */
  async function signOut() {
    await mutate(async (state) => {
      Object.assign(state, emptyState());
    });
    return session.signOut();
  }

  /**
   * Deletes every synced row this user owns on the server (RLS scopes it) and
   * signs out. Without the sign-out the next sync (a 5 s timer, coming back to
   * the app, the network returning, another device) uploaded everything again,
   * so "server copy deleted" was a promise the app broke seconds later
   * (REVIEW-thermo-cuentas 4).
   */
  async function deleteRemoteData() {
    if (!configured()) return NOT_CONFIGURED;
    try {
      const sent = await authedFetch(`${base()}/rest/v1/${TABLE}?store=not.is.null`, {
        method: 'DELETE',
      });
      if (!sent.ok) return sent;
      if (!sent.response.ok) return { ok: false, reason: 'http', status: sent.response.status };
    } catch (error) {
      return { ok: false, reason: 'offline', error };
    }
    await signOut();
    return { ok: true };
  }

  const pending = async () => (await loadState()).queue.length;
  const lastSync = async () => (await loadState()).lastSync;

  /** Mirrors every local write/deletion of a synced store into the queue.
   * Idempotent: main.js and the Account screen may call it after sign-in. */
  let detach = null;
  function attach() {
    if (detach) return detach;
    const subscribe = store.onWrite ?? onWrite;
    detach = subscribe((change) => {
      // Only writes that came from the app (not from a pulled row) are queued.
      if (change?.origin === 'sync' || !SYNC_STORES.includes(change.store)) return undefined;
      return change.deleted
        ? enqueueDelete(change.store, change.key)
        : enqueue(change);
    });
    return detach;
  }

  return {
    isConfigured: configured,
    signUpWithPassword: session.signUpWithPassword,
    signInWithPassword: session.signInWithPassword,
    adoptSession: session.adopt,
    exchangeOAuthCode: session.exchangeCode,
    signOut,
    getSession,
    refreshSession: session.refresh,
    live: session.live,
    push,
    pull,
    syncNow,
    enqueue,
    enqueueDelete,
    deleteRemoteData,
    ping,
    pruneQueue,
    pending,
    lastSync,
    attach,
  };
}

/** App-wide instance (global storage + global fetch + the bundled config). */
export const sync = createSync();
