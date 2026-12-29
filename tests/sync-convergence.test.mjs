/**
 * sync-convergence.test.mjs — two real sync clients against one in-memory fake
 * Supabase server. Covers the REVIEW #17 failures: a stale device overwriting a
 * newer one, deletions not propagating, reconnect and idempotency.
 *
 * Run: node --test tests/sync-convergence.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDriver, createStorage } from '../src/storage.js';
import { createSync } from '../src/sync/client.js';

const CONFIG = { url: 'https://demo.supabase.co', anonKey: 'public-anon-key' };
const SEP = '\u0000';
const idOf = (store, key) => `${store}${SEP}${key}`;

/** In-memory stand-in for Supabase: auth, upsert, list and scoped delete. */
function createServer({ now = () => Date.now() } = {}) {
  const rows = new Map();
  const requests = [];
  const respond = (json, status = 200) => ({ ok: status < 400, status, json: async () => json });
  const server = { rows, requests, onGet: null, onPost: null, fetchFor: null, now, maxRows: null };
  // BEFORE UPDATE trigger cap (deploy/supabase-schema.sql, REVIEW-2 I17).
  const FUTURE_CAP_MS = 5 * 60 * 1000;

  const fetchFor = (label) => async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ label, method, path: u.pathname, search: u.search, headers: options.headers ?? {}, body });
    if (u.pathname === '/auth/v1/token' && u.search.includes('grant_type=password')) {
      return respond({ access_token: `T-${label}`, refresh_token: `R-${label}`, user: { id: 'u1' } });
    }
    if (u.pathname === '/auth/v1/token') {
      return respond({ access_token: `T-${label}-new`, refresh_token: `R-${label}-new` });
    }
    if (u.pathname === '/auth/v1/logout') return respond({});
    if (u.pathname !== '/rest/v1/sync_blobs') return respond({}, 404);

    if (method === 'POST') {
      // An upsert that conflicts becomes an UPDATE, and the BEFORE UPDATE
      // trigger on sync_blobs keeps the row with the NEWER updated_at — a stale
      // device cannot overwrite a newer server row (deploy/supabase-schema.sql).
      // A clock more than 5 minutes ahead is capped, so a skewed clock cannot
      // block a row for long (REVIEW-2 I17).
      const saved = [];
      for (const row of body) {
        const key = idOf(row.store, row.key);
        const prev = rows.get(key);
        let stamp = Date.parse(row.updated_at);
        if (stamp > now() + FUTURE_CAP_MS) stamp = now() + FUTURE_CAP_MS;
        if (prev && stamp < Date.parse(prev.updated_at)) { saved.push({ ...prev }); continue; }
        const stored = { ...row, updated_at: new Date(stamp).toISOString(), user_id: 'u1' };
        rows.set(key, stored);
        saved.push({ ...stored });
      }
      if (server.onPost) await server.onPost(label);
      // `Prefer: return=representation`: the client adopts the stored (capped)
      // updated_at, exactly like Supabase (REVIEW-3 I11).
      return respond(saved, 201);
    }
    if (method === 'DELETE') {
      rows.clear();
      return respond({});
    }
    // GET: snapshot the rows first, then let a test interleave a concurrent
    // write (the race window between this client's pull and its push).
    // PostgREST honours `order` + `limit`/`offset` and never returns more than
    // `max_rows` (1000 in Supabase), which is what the pull must page around.
    const sorted = [...rows.values()].sort((a, b) => `${a.store}\u0000${a.key}`.localeCompare(`${b.store}\u0000${b.key}`));
    const limit = Number(u.searchParams.get('limit') ?? 0) || sorted.length;
    const offset = Number(u.searchParams.get('offset') ?? 0) || 0;
    const cap = Math.min(limit, server.maxRows ?? Infinity);
    const snapshot = sorted.slice(offset, offset + cap).map((row) => ({ ...row }));
    const res = respond(snapshot);
    if (server.onGet) await server.onGet(label);
    return res;
  };

  server.fetchFor = fetchFor;
  return server;
}

function makeClient(server, label, startAt = 1000, gate = { offline: false }) {
  const clock = { t: startAt };
  const store = createStorage(memoryDriver());
  const fetchImpl = async (url, options = {}) => {
    if (gate.offline) throw new TypeError('Failed to fetch');
    return server.fetchFor(label)(url, options);
  };
  const sync = createSync({
    fetch: fetchImpl,
    storage: store,
    now: () => clock.t,
    config: CONFIG,
  });
  return { label, clock, store, sync, gate, attach: () => sync.attach() };
}

async function ready(server, label, startAt, gate) {
  const client = makeClient(server, label, startAt, gate);
  await client.sync.signInWithPassword('me@example.com', 'hunter2-hunter2');
  client.attach();
  return client;
}

// --------------------------------------------------------------------------
// REVIEW #17 (a)+(b): every write must be queued and a stale device must not
// overwrite a newer remote value (pull -> merge -> push, not push -> pull).
// --------------------------------------------------------------------------

test('two devices: an edit on A reaches B (pull before push)', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('settings', 'theme', 'dark');
  assert.equal(await A.sync.pending(), 1, 'the write hook queued the change');

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal(await B.store.get('settings', 'theme'), 'dark');
});

test('concurrent edits of the same key converge to the newer timestamp', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('settings', 'theme', 'light'); // A stamp 1000
  await B.store.set('settings', 'theme', 'dark'); // B stamp 2000

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);
  // A had already pushed its older row; a second sync on A must pull B's newer
  // row instead of pushing its stale copy again.
  assert.equal((await A.sync.syncNow()).ok, true);

  assert.equal(await A.store.get('settings', 'theme'), 'dark');
  assert.equal(await B.store.get('settings', 'theme'), 'dark');
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'dark');
});

test('a write landing between A pull and A push is not lost (trigger keeps newer row)', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('settings', 'theme', 'light'); // A stamp 1000
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'light');

  // B edits (stamp 2000) but has not pushed yet.
  await B.store.set('settings', 'theme', 'dark');
  // Race: B pushes right after A's pull GET is snapshotted, before A's POST.
  server.onGet = async (label) => {
    if (label !== 'A') return;
    server.onGet = null;
    assert.equal((await B.sync.syncNow()).ok, true); // server dark@2000
  };

  A.clock.t = 3000;
  assert.equal((await A.sync.syncNow()).ok, true);

  // A pulled the stale snapshot (light@1000) and tried to push it back, but the
  // trigger kept B's newer row: the server is still dark.
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'dark');
  // A learns dark on its next pull.
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.store.get('settings', 'theme'), 'dark');
});

test('same-millisecond edits pick the same winner on both devices', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 5000);
  const B = await ready(server, 'B', 5000);

  await A.store.set('progress', 'lesson-1', { done: 'alpha' });
  await B.store.set('progress', 'lesson-1', { done: 'beta' });

  for (const client of [A, B, A, B]) assert.equal((await client.sync.syncNow()).ok, true);

  const a = await A.store.get('progress', 'lesson-1');
  const b = await B.store.get('progress', 'lesson-1');
  assert.deepEqual(a, b, 'no divergence on a timestamp tie');
});

// --------------------------------------------------------------------------
// REVIEW #17 (c): removals must become tombstones instead of reappearing.
// --------------------------------------------------------------------------

test('a deletion propagates to the other device and stays deleted', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('progress', 'lesson-1', { completed: true });
  await A.sync.syncNow();
  await B.sync.syncNow();
  assert.deepEqual(await B.store.get('progress', 'lesson-1'), { completed: true });

  A.clock.t = 3000;
  await A.store.remove('progress', 'lesson-1'); // storage hook -> enqueueDelete
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);

  assert.equal(await A.store.get('progress', 'lesson-1'), undefined);
  assert.equal(await B.store.get('progress', 'lesson-1'), undefined, 'not resurrected on B');
  assert.equal(server.rows.get(idOf('progress', 'lesson-1')).deleted, true);

  // A later sync from A must not resurrect it either.
  await A.sync.syncNow();
  await B.sync.syncNow();
  assert.equal(await B.store.get('progress', 'lesson-1'), undefined);
});

test('a delete newer than a concurrent edit wins on both devices', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('srs', 'd1', { id: 'd1', reviews: 1 });
  await A.sync.syncNow();
  await B.sync.syncNow();

  A.clock.t = 4000;
  B.clock.t = 3000;
  await A.store.remove('srs', 'd1');
  await B.store.set('srs', 'd1', { id: 'd1', reviews: 2 }); // older edit

  await A.sync.syncNow();
  await B.sync.syncNow();
  await A.sync.syncNow();

  assert.equal(await A.store.get('srs', 'd1'), undefined);
  assert.equal(await B.store.get('srs', 'd1'), undefined);
});

test('an edit newer than a concurrent delete resurrects on both devices', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await A.store.set('srs', 'd1', { id: 'd1', reviews: 1 });
  await A.sync.syncNow();
  await B.sync.syncNow();

  A.clock.t = 3000;
  B.clock.t = 4000;
  await A.store.remove('srs', 'd1');
  await B.store.set('srs', 'd1', { id: 'd1', reviews: 9 }); // newer deliberate edit

  await A.sync.syncNow();
  await B.sync.syncNow();
  await A.sync.syncNow();

  assert.equal((await A.store.get('srs', 'd1')).reviews, 9);
  assert.equal((await B.store.get('srs', 'd1')).reviews, 9);
});

// --------------------------------------------------------------------------
// Reconnection, idempotency, secrets, expiry.
// --------------------------------------------------------------------------

test('offline edits stay queued and reach the server after reconnecting', async () => {
  const server = createServer();
  const gate = { offline: false };
  const A = await ready(server, 'A', 1000, gate);
  const B = await ready(server, 'B', 2000);

  gate.offline = true;
  await A.store.set('settings', 'fontScale', 1.3);
  const failed = await A.sync.syncNow();
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'offline');
  assert.equal(await A.sync.pending(), 1);

  gate.offline = false;
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.sync.pending(), 0);
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal(await B.store.get('settings', 'fontScale'), 1.3);
});

test('repeated syncs are idempotent: no duplicate rows, no drift', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'theme', 'dark');
  await A.store.set('progress', 'lesson-1', { completed: true });
  await A.sync.syncNow();
  const before = [...server.rows.keys()].sort();

  await A.sync.syncNow();
  await A.sync.syncNow();

  assert.deepEqual([...server.rows.keys()].sort(), before);
  assert.equal(server.rows.size, 2);
  assert.equal(await A.sync.pending(), 0);
  assert.equal(await A.store.get('settings', 'theme'), 'dark');
});

test('sync never uploads the OpenRouter key or the sync session', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('meta', 'openrouterKey', 'sk-secret');
  await A.store.set('meta', 'syncSession', { access_token: 'secret' });
  await A.store.set('settings', 'theme', 'dark');
  await A.sync.syncNow();

  const pushed = server.requests.filter((r) => r.method === 'POST' && r.path === '/rest/v1/sync_blobs');
  const body = pushed.flatMap((r) => r.body);
  assert.ok(body.length > 0, 'a push happened');
  assert.equal(body.some((row) => row.store === 'meta' || JSON.stringify(row).includes('sk-secret')), false);
});

test('an expired token is refreshed once and the request retried', async () => {
  const server = createServer();
  const store = createStorage(memoryDriver());
  let restCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url);
    if (u.pathname === '/rest/v1/sync_blobs' && (options.method ?? 'GET') === 'POST') {
      restCalls += 1;
      if (restCalls === 1) return { ok: false, status: 401, json: async () => ({}) };
    }
    return server.fetchFor('A')(url, options);
  };
  const sync = createSync({ fetch: fetchImpl, storage: store, now: () => 1000, config: CONFIG });
  await sync.signInWithPassword('me@example.com', 'hunter2-hunter2');
  sync.attach();

  await store.set('settings', 'theme', 'dark');
  const result = await sync.syncNow();
  assert.equal(result.ok, true);

  const tokenCalls = server.requests.filter((r) => r.path === '/auth/v1/token' && r.search.includes('refresh_token'));
  assert.equal(tokenCalls.length, 1, 'refreshed exactly once');
  const finalPost = server.requests.filter((r) => r.method === 'POST' && r.path === '/rest/v1/sync_blobs').at(-1);
  assert.equal(finalPost.headers.Authorization, 'Bearer T-A-new');
  assert.equal((await sync.getSession()).refresh_token, 'R-A-new');
});
// --------------------------------------------------------------------------
// REVIEW-2 I17: races in syncState, srs convergence, skewed clocks.
// --------------------------------------------------------------------------

test('I17: an srs card with more reviews wins and both devices converge (6/6/6)', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 900);

  // A has the newer clock but fewer reviews; B studied more with an older clock.
  A.clock.t = 1000;
  await A.store.set('srs', 'd1', { id: 'd1', reviews: 5 });
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);

  B.clock.t = 900;
  await B.store.set('srs', 'd1', { id: 'd1', reviews: 6 });
  assert.equal((await B.sync.syncNow()).ok, true);
  A.clock.t = 1100;
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);

  assert.equal((await A.store.get('srs', 'd1')).reviews, 6);
  assert.equal((await B.store.get('srs', 'd1')).reviews, 6);
  assert.equal(server.rows.get(idOf('srs', 'd1')).value.reviews, 6);
});

test('I17: a write during a push is not lost (serialized state)', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'theme', 'dark');
  let writeDuringPush = null;
  server.onPost = () => {
    if (writeDuringPush) return;
    // Fires while the push POST is in flight; must not be overwritten by push.
    writeDuringPush = A.store.set('settings', 'fontScale', 1.2);
  };
  assert.equal((await A.sync.syncNow()).ok, true);
  await writeDuringPush;

  assert.equal(await A.store.get('settings', 'fontScale'), 1.2);
  assert.equal((await A.sync.pending()) >= 1, true, 'the mid-push write is still queued');
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('settings', 'fontScale')).value, 1.2);
});

test('I17: a clock a year ahead is capped by the server and does not block', async () => {
  const base = 1_000_000;
  const server = createServer({ now: () => base });
  const A = await ready(server, 'A', base + 365 * 24 * 3600 * 1000);

  await A.store.set('settings', 'theme', 'dark');
  assert.equal((await A.sync.syncNow()).ok, true);
  const stamp = Date.parse(server.rows.get(idOf('settings', 'theme')).updated_at);
  assert.ok(stamp <= base + 5 * 60 * 1000, `capped to +5 min (got +${(stamp - base) / 1000}s)`);

  // A sane device editing after the cap still wins.
  const B = await ready(server, 'B', base);
  B.clock.t = base + 6 * 60 * 1000;
  await B.store.set('settings', 'theme', 'light');
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'light');
});

test('I11: a year-ahead clock adopts the capped stamp and cannot beat a later edit', async () => {
  const base = 1_000_000;
  let serverNow = base;
  const server = createServer({ now: () => serverNow });
  const A = await ready(server, 'A', base + 365 * 24 * 3600 * 1000);
  const B = await ready(server, 'B', base);

  // The first upload is an INSERT; the cap must fire on it too (the old trigger
  // only ran on UPDATE) and A must adopt the returned stamp.
  await A.store.set('settings', 'theme', 'dark');
  assert.equal((await A.sync.syncNow()).ok, true);
  const inserted = Date.parse(server.rows.get(idOf('settings', 'theme')).updated_at);
  assert.ok(inserted <= base + 5 * 60 * 1000, `insert capped (got +${(inserted - base) / 1000}s)`);

  // Server clock moves past the cap; B edits normally and must win for good.
  serverNow = base + 10 * 60 * 1000;
  B.clock.t = base + 10 * 60 * 1000;
  await B.store.set('settings', 'theme', 'light');
  assert.equal((await B.sync.syncNow()).ok, true);

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.store.get('settings', 'theme'), 'light');
  assert.equal(await B.store.get('settings', 'theme'), 'light');
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'light');
});

test('I12: a local write does not wait for a slow push', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'theme', 'dark');

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let postStarted;
  const started = new Promise((resolve) => { postStarted = resolve; });
  server.onPost = async () => { postStarted(); await gate; };

  const syncing = A.sync.syncNow();
  await started; // the POST is now held open

  const t0 = Date.now();
  await A.store.set('srs', 'card-1', { id: 'card-1', reviews: 1 });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 50, `the write waited ${elapsed}ms for the push`);
  assert.equal((await A.store.get('srs', 'card-1')).id, 'card-1');

  // A key that was ALREADY in the in-flight batch, rewritten before it lands:
  // it must stay queued (the dequeue compares the stamp that was sent) and the
  // next push must carry the new value. The clock advances so the
  // rewrite is a genuinely newer stamp, not a deduplicated retry.
  A.clock.t = 1500;
  await A.store.set('settings', 'theme', 'light');

  release();
  assert.equal((await syncing).ok, true);
  assert.equal((await A.sync.pending()) >= 2, true, 'the mid-push writes stay queued');
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('srs', 'card-1')).value.reviews, 1);
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'light', 'the rewrite was pushed');
});

test('M5: a key deleted while the push is in flight is not resurrected', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  // A first version on the server, so a resurrection would overwrite it.
  await A.store.set('srs', 'card-del', { id: 'card-del', reviews: 1 });
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('srs', 'card-del')).value.reviews, 1);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let postStarted;
  const started = new Promise((resolve) => { postStarted = resolve; });
  server.onPost = async () => { postStarted(); await gate; };

  A.clock.t = 1500;
  await A.store.set('srs', 'card-del', { id: 'card-del', reviews: 2 });
  const syncing = A.sync.syncNow();
  await started; // the POST is now held open, carrying reviews:2

  // A key of the in-flight batch is deleted before it lands: the tombstone is
  // newer, so the deletion must win, not the value that is still on the wire.
  A.clock.t = 2000;
  await A.store.remove('srs', 'card-del');
  release();
  assert.equal((await syncing).ok, true);
  assert.equal((await A.sync.pending()) >= 1, true, 'the deletion stays queued');
  assert.equal((await A.sync.syncNow()).ok, true);

  assert.equal(server.rows.get(idOf('srs', 'card-del')).deleted, true, 'the deletion reaches the server');
  assert.equal(await A.store.get('srs', 'card-del'), undefined, 'the deletion is not undone locally');
});

// --------------------------------------------------------------------------
// REVIEW-thermo-cuentas, ronda 2. Los hallazgos 1, 2, 3, 7 y 8 con prueba.
// --------------------------------------------------------------------------

const gamificationState = (patch) => ({
  points: 0,
  streak: 0,
  bestStreak: 0,
  lastDay: null,
  days: {},
  dayEvents: {},
  dayPoints: {},
  events: {},
  levels: {},
  freezesUsed: [],
  achievements: {},
  ...patch,
});

test('1: dos aparatos que estudian sin red suman puntos y dias, no se pisan', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  // A: 10 + 50 puntos en dos dias. B: 30 puntos el mismo segundo dia.
  await A.store.set('gamification', 'state', gamificationState({
    points: 60,
    streak: 2,
    bestStreak: 2,
    lastDay: 101,
    days: { 100: 1, 101: 1 },
    dayEvents: { 100: { review_done: 1 }, 101: { lesson_done: 1 } },
    dayPoints: { 100: 10, 101: 50 },
    events: { review_done: 1, lesson_done: 1 },
    achievements: { first: 900 },
  }));
  await B.store.set('gamification', 'state', gamificationState({
    points: 30,
    streak: 1,
    bestStreak: 1,
    lastDay: 102,
    days: { 102: 3 },
    dayEvents: { 102: { review_done: 3 } },
    dayPoints: { 102: 30 },
    events: { review_done: 4 },
    achievements: { second: 950 },
  }));

  for (const client of [A, B, A]) assert.equal((await client.sync.syncNow()).ok, true);

  for (const client of [A, B]) {
    const state = await client.store.get('gamification', 'state');
    assert.equal(state.points, 90, `${client.label}: 10 + 50 + 30 = 90 puntos`);
    assert.deepEqual(state.days, { 100: 1, 101: 1, 102: 3 }, `${client.label}: union de dias`);
    assert.equal(state.streak, 3, `${client.label}: racha recalculada de los dias`);
    assert.deepEqual(Object.keys(state.achievements).sort(), ['first', 'second']);
  }
  assert.equal(server.rows.get(idOf('gamification', 'state')).value.points, 90);
  assert.equal((await A.sync.pending()), 0, 'nada queda pendiente');
});

test('2: un aparato con la hora atrasada no pierde su ultima edicion', async () => {
  const server = createServer({ now: () => 100_000 });
  const A = await ready(server, 'A', 2000);
  const B = await ready(server, 'B', 1000); // una hora "atrasado" respecto a A

  await A.store.set('settings', 'theme', 'dark');
  assert.equal((await A.sync.syncNow()).ok, true);

  // B edita DESPUES, pero su reloj sigue por detras del sello de A.
  await B.store.set('settings', 'theme', 'light');
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal((await A.sync.syncNow()).ok, true);

  assert.equal(await A.store.get('settings', 'theme'), 'light', 'A recibe la edicion de B');
  assert.equal(await B.store.get('settings', 'theme'), 'light', 'B conserva la suya');
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'light');
});

test('3: escribir mientras la app aplica el pull no pierde el cambio', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  server.rows.set(idOf('progress', 'lesson-1'), {
    store: 'progress', key: 'lesson-1', value: { remote: 1 }, deleted: false,
    updated_at: new Date(2000).toISOString(), user_id: 'u1',
  });
  server.rows.set(idOf('progress', 'lesson-9'), {
    store: 'progress', key: 'lesson-9', value: { remote: 9 }, deleted: false,
    updated_at: new Date(2000).toISOString(), user_id: 'u1',
  });
  server.rows.set(idOf('settings', 'theme'), {
    store: 'settings', key: 'theme', value: 'remote', deleted: false,
    updated_at: new Date(2000).toISOString(), user_id: 'u1',
  });

  // El usuario responde una tarjeta justo cuando el pull acaba de escribir la
  // primera fila: otra clave y una clave que tambien viene del servidor.
  let fired = false;
  A.store.onWrite(async (change) => {
    if (change.origin !== 'sync' || fired) return;
    fired = true;
    await A.store.set('progress', 'lesson-9', { mine: true });
    await A.store.set('settings', 'theme', 'mine');
  });

  const result = await A.sync.syncNow();
  assert.equal(result.ok, true);
  assert.equal(await A.store.get('progress', 'lesson-9').then((v) => v.mine), true, 'el valor del usuario gana');
  assert.equal(await A.store.get('settings', 'theme'), 'mine');
  // Y los dos cambios quedan apuntados y llegan al servidor, no se pierden.
  assert.deepEqual(server.rows.get(idOf('progress', 'lesson-9')).value, { mine: true });
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'mine');
  const stamps = (await A.store.get('meta', 'syncState')).updatedAt;
  assert.ok(stamps[idOf('progress', 'lesson-9')] > 0);
  assert.ok(stamps[idOf('settings', 'theme')] > 0);
  assert.equal(await A.sync.pending(), 0, 'lo escrito durante el pull ya se envio');
});

test('7: el pull pide por paginas y recibe las 2500 filas', async () => {
  const server = createServer();
  server.maxRows = 1000; // lo que hace Supabase con max_rows por defecto
  for (let i = 0; i < 2500; i += 1) {
    server.rows.set(idOf('srs', `c${i}`), {
      store: 'srs', key: `c${i}`, value: { id: `c${i}`, reviews: 1 }, deleted: false,
      updated_at: new Date(2000).toISOString(), user_id: 'u1',
    });
  }
  const A = await ready(server, 'A', 1000);
  assert.equal((await A.sync.pull()).ok, true);
  assert.equal((await A.store.list('srs')).length, 2500, 'ninguna fila se queda sin bajar');
});

test('8: solo se sube lo que cambio, y tres sincronizaciones a la vez hacen dos como mucho', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  await A.store.set('srs', 'd1', { id: 'd1', reviews: 1 });
  await A.store.set('srs', 'd2', { id: 'd2', reviews: 1 });
  assert.equal((await A.sync.syncNow()).ok, true);
  const firstPush = server.requests.filter((r) => r.method === 'POST').at(-1).body.length;
  assert.equal(firstPush, 2, 'la primera vez sube lo que hay');

  A.clock.t = 2000;
  await A.store.set('srs', 'd2', { id: 'd2', reviews: 2 });
  const before = server.requests.length;
  assert.equal((await A.sync.syncNow()).ok, true);
  const pushes = server.requests.slice(before).filter((r) => r.method === 'POST');
  assert.equal(pushes.length, 1, 'un solo envio');
  assert.deepEqual(pushes[0].body.map((r) => r.key), ['d2'], 'solo la clave tocada');

  // Tres sincronizaciones a la vez: una corre, las otras se funden en una sola.
  const gets = () => server.requests.filter((r) => r.method === 'GET').length;
  const baseline = gets();
  const results = await Promise.all([A.sync.syncNow(), A.sync.syncNow(), A.sync.syncNow()]);
  for (const result of results) assert.equal(result.ok, true);
  assert.ok(gets() - baseline <= 2, `GETs: ${gets() - baseline}`);
});

test('N1: no se pisa lo que el otro aparato sube durante el pull; lo fusionado vuelve al servidor', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  // A: 10 + 50 puntos y una tarjeta con 5 repasos. B: 30 puntos (otro dia) y
  // la misma tarjeta con 6 repasos, sellada mas tarde.
  await A.store.set('gamification', 'state', gamificationState({
    points: 60,
    streak: 2,
    bestStreak: 2,
    lastDay: 101,
    days: { 100: 1, 101: 1 },
    dayEvents: { 100: { review_done: 1 }, 101: { lesson_done: 1 } },
    dayPoints: { 100: 10, 101: 50 },
    events: { review_done: 1, lesson_done: 1 },
  }));
  await A.store.set('srs', 'd1', { id: 'd1', reviews: 5 });
  await B.store.set('gamification', 'state', gamificationState({
    points: 30,
    streak: 1,
    bestStreak: 1,
    lastDay: 102,
    days: { 102: 3 },
    dayEvents: { 102: { review_done: 3 } },
    dayPoints: { 102: 30 },
    events: { review_done: 3 },
  }));
  await B.store.set('srs', 'd1', { id: 'd1', reviews: 6 });

  // B sincroniza justo despues de que A fotografíe el servidor (aun vacio) y
  // antes de que A envie: A recibe la foto vieja y su envio es rechazado.
  let interleaved = false;
  server.onGet = async (label) => {
    if (label !== 'A' || interleaved) return;
    interleaved = true;
    server.onGet = null;
    assert.equal((await B.sync.syncNow()).ok, true);
  };

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(interleaved, true, 'B sincronizo entre el pull y el envio de A');
  assert.equal((await B.sync.syncNow()).ok, true);

  for (const client of [A, B]) {
    const state = await client.store.get('gamification', 'state');
    assert.equal(state.points, 90, `${client.label}: los puntos de los dos aparatos`);
    assert.equal((await client.store.get('srs', 'd1')).reviews, 6, `${client.label}: ganan los 6 repasos`);
  }
  assert.equal(server.rows.get(idOf('gamification', 'state')).value.points, 90, 'el servidor tambien tiene 90');
  assert.equal(server.rows.get(idOf('srs', 'd1')).value.reviews, 6, 'y la tarjeta con 6');
  assert.equal(await A.sync.pending(), 0, 'A no deja nada pendiente');
});

test('N1b: reordenar las claves en el servidor (jsonb) no se toma por un cambio', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'config', { theme: 'dark', fontScale: 1.2, accent: 'blue' });
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.sync.pending(), 0);

  // Postgres jsonb no conserva el orden de las claves: al bajar la fila puede
  // venir reordenada. Eso no es un cambio y no debe reenviarse en cada sync.
  const row = server.rows.get(idOf('settings', 'config'));
  server.rows.set(idOf('settings', 'config'), {
    ...row,
    value: Object.fromEntries(Object.entries(row.value).reverse()),
  });
  const before = server.requests.filter((r) => r.method === 'POST').length;
  assert.equal((await A.sync.syncNow()).ok, true);
  const posts = server.requests.filter((r) => r.method === 'POST').length - before;
  assert.equal(posts, 0, 'ningun envio por el reordenado');
});

test('N3: tras borrar la copia del servidor, B vuelve a subir sus tarjetas y C las recibe', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  for (let i = 1; i <= 3; i += 1) {
    await A.store.set('srs', `c${i}`, { id: `c${i}`, reviews: 1 });
  }
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal(server.rows.size, 3, 'las 3 tarjetas estan en el servidor');

  // A borra la copia del servidor y cierra su sesion. B sigue con la suya y no
  // ha tocado nada: antes no volvia a subir lo ya sincronizado.
  assert.equal((await A.sync.deleteRemoteData()).ok, true);
  assert.equal(server.rows.size, 0, 'el servidor se queda vacio');
  assert.equal(await A.sync.getSession(), null, 'A cerro la sesion');

  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal(server.rows.size, 3, 'B repara solo el servidor');

  const C = await ready(server, 'C', 3000);
  assert.equal((await C.sync.syncNow()).ok, true);
  assert.equal((await C.store.list('srs')).length, 3, 'un aparato nuevo entra con las 3');
});

/** Fake `navigator.locks` shared by two tabs: same name = serialised. */
function createLocks() {
  const chains = new Map();
  return {
    request(name, fn) {
      const run = (chains.get(name) ?? Promise.resolve()).then(() => fn());
      chains.set(name, run.then(() => undefined, () => undefined));
      return run;
    },
  };
}

test('N2: dos pestañas escribiendo a la vez no pierden una clave de la cola', async () => {
  const server = createServer();
  const base = memoryDriver();
  // A real IndexedDB read is slow, so two tabs overlap. Hold the first two
  // syncState reads until both are waiting: without the lock both see the same
  // queue and the second save overwrites the first entry (P2).
  let waiting = [];
  const slowState = {
    ...base,
    get(s, k) {
      if (s !== 'meta' || k !== 'syncState') return base.get(s, k);
      return new Promise((resolve, reject) => {
        const release = () => base.get(s, k).then(resolve, reject);
        waiting.push(release);
        if (waiting.length >= 2) {
          const all = waiting;
          waiting = [];
          for (const fn of all) fn();
        } else {
          setTimeout(() => {
            const at = waiting.indexOf(release);
            if (at >= 0) { waiting.splice(at, 1); release(); }
          }, 20);
        }
      });
    },
  };
  const locks = createLocks();

  // Two tabs: separate storage wrappers (each one only observes its own
  // writes) but the same IndexedDB/localStorage, so they share meta/syncState.
  const makeTab = async (startAt) => {
    const clock = { t: startAt };
    const store = createStorage(slowState);
    const sync = createSync({
      fetch: (url, options) => server.fetchFor('A')(url, options),
      storage: store,
      now: () => clock.t,
      config: CONFIG,
      locks,
    });
    await sync.signInWithPassword('me@example.com', 'hunter2-hunter2');
    sync.attach();
    return { store, sync, clock };
  };
  const A = await makeTab(1000);
  const B = await makeTab(1000);

  // One write per tab, at the same time.
  await Promise.all([
    A.store.set('settings', 'x', 1),
    B.store.set('settings', 'y', 1),
  ]);
  assert.equal(await A.sync.pending(), 2, 'las dos claves quedan pendientes');

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(server.rows.get(idOf('settings', 'x'))?.value, 1, 'x llega al servidor');
  assert.equal(server.rows.get(idOf('settings', 'y'))?.value, 1, 'y tambien y');
});

test('M1: cerrar sesion vacia sellos, borrados y cola del motor de sincronizacion', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'theme', 'dark');
  await A.store.set('progress', 'lesson-1', { done: true });
  await A.store.remove('progress', 'old-lesson');
  assert.ok((await A.sync.pending()) >= 2, 'hay cambios pendientes');

  assert.equal((await A.sync.signOut()).ok, true);
  assert.equal(await A.sync.getSession(), null, 'la sesion se ha ido');

  const state = await A.store.get('meta', 'syncState');
  assert.ok(state, 'el estado se vacia, no se borra fuera de la cadena');
  assert.deepEqual(state.updatedAt, {}, 'sin sellos de la cuenta anterior');
  assert.deepEqual(state.deleted, {}, 'sin borrados de la cuenta anterior');
  assert.deepEqual(state.queue, [], 'sin claves pendientes');
});

// --------------------------------------------------------------------------
// N5 (REVIEW-thermo-cuentas-ronda-3): one placement exam on each device must
// end up as TWO results everywhere once they sync, not as the longest side.
// --------------------------------------------------------------------------

test('N5: un examen de nivel en cada aparato sobrevive a la sincronizacion', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  const a1 = { date: '2026-12-01T10:00:00.000Z', level: 2 };
  const b1 = { date: '2026-12-02T10:00:00.000Z', level: 3 };
  await A.store.set('progress', 'placement:history', [a1]);
  await B.store.set('progress', 'placement:history', [b1]);

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal((await B.sync.syncNow()).ok, true);
  assert.equal((await A.sync.syncNow()).ok, true);

  const expected = [a1, b1];
  assert.deepEqual(await A.store.get('progress', 'placement:history'), expected, 'A conserva los dos');
  assert.deepEqual(await B.store.get('progress', 'placement:history'), expected, 'B tambien');
  assert.deepEqual(server.rows.get(idOf('progress', 'placement:history')).value, expected, 'y el servidor');
});

// --------------------------------------------------------------------------
// M6 (REVIEW-thermo-cuentas-ronda-3): creating and deleting a setting before
// the debounced push left the id in the queue forever, so the Account screen
// said "1 cambio esperando" with nothing to send.
// --------------------------------------------------------------------------

test('M6: crear y borrar antes de sincronizar no deja la cola colgada', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);

  await A.store.set('settings', 'tmp', 'x');
  await A.store.remove('settings', 'tmp');
  assert.equal(await A.sync.pending(), 1, 'el borrado esta pendiente');

  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.sync.pending(), 0, 'la cola queda vacia');
  assert.equal(server.rows.has(idOf('settings', 'tmp')), false, 'no se sube una fila inutil');
  const state = await A.store.get('meta', 'syncState');
  assert.deepEqual(state.queue, []);
  assert.deepEqual(state.deleted, {}, 'tampoco queda el borrado colgando');
});

// --------------------------------------------------------------------------
// M7 (REVIEW-thermo-cuentas-ronda-3): a pull that is already running used to
// stamp rows AFTER signOut, leaving the previous account's stamps behind.
// --------------------------------------------------------------------------

test('M7: un pull en curso no sella nada despues de cerrar sesion', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 2000);

  await B.store.set('settings', 'theme', 'dark');
  assert.equal((await B.sync.syncNow()).ok, true);

  // A's pull gets its rows, then A signs out before the merge is recorded.
  server.onGet = async (label) => {
    if (label !== 'A') return;
    server.onGet = null;
    assert.equal((await A.sync.signOut()).ok, true);
  };
  const result = await A.sync.pull();
  assert.equal(result.ok, false, 'el pull no finge haber terminado');
  assert.equal(result.reason, 'not-signed-in');

  const state = await A.store.get('meta', 'syncState');
  assert.deepEqual(state.updatedAt, {}, 'sin sellos de la cuenta anterior');
  assert.deepEqual(state.deleted, {});
  assert.deepEqual(state.queue, []);
  assert.equal(await A.sync.getSession(), null);
});

// --------------------------------------------------------------------------
// M8 (REVIEW-thermo-cuentas-ronda-3): push() reports its refused rows instead
// of leaving a module flag for syncNow to read.
// --------------------------------------------------------------------------

test('M8: push() devuelve cuantos rechazo el servidor y la fila sigue en cola', async () => {
  const server = createServer();
  const A = await ready(server, 'A', 1000);
  const B = await ready(server, 'B', 9000);

  await A.store.set('settings', 'theme', 'light'); // A stamp 1000
  await B.store.set('settings', 'theme', 'dark'); // B stamp 9000
  assert.equal((await B.sync.syncNow()).ok, true, 'el servidor tiene dark@9000');

  const result = await A.sync.push();
  assert.equal(result.ok, true);
  assert.equal(result.refused, 1, 'el servidor conservo su fila mas nueva');
  assert.ok((await A.sync.pending()) >= 1, 'la fila rechazada sigue pendiente');
  assert.equal(server.rows.get(idOf('settings', 'theme')).value, 'dark');

  // Y syncNow sigue gastando otra pasada hasta que A y servidor coinciden.
  assert.equal((await A.sync.syncNow()).ok, true);
  assert.equal(await A.store.get('settings', 'theme'), server.rows.get(idOf('settings', 'theme')).value, 'A y servidor coinciden');
});
