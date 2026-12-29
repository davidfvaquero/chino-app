/**
 * anki-privacy.test.mjs — what an imported card sends to the account, compared
 * with the notice shown before importing (`anki.package.notice`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStorage, memoryDriver } from '../src/storage.js';
import { createSync } from '../src/sync/client.js';
import { makeCard } from '../src/srs.js';

const NOTICE = JSON.parse(readFileSync(new URL('../src/locales/es.d/anki.json', import.meta.url), 'utf8')).anki.package.notice;

const card = {
  ...makeCard({ id: 'secreto', hanzi: '记号甲', pinyin: 'jì hào jiǎ', english: ['MARK-EN'], meaningEs: ['MARK-ES'], kind: 'phrase' }, 1_000),
  example: 'MARK-EX',
  ankiFront: 'MARK-FRONT',
  ankiBack: 'MARK-BACK',
};

function recordingSync(store) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
    return { ok: true, status: 200, json: async () => [] };
  };
  const sync = createSync({ fetch: fetchImpl, storage: store, now: () => 2_000, config: { url: 'https://sync.test', anonKey: 'public' } });
  return { sync, calls };
}

test('with an account the srs row sends card text and schedule; the notice says so', async () => {
  const store = createStorage(memoryDriver());
  await store.set('srs', card.id, card);
  await store.set('meta', 'syncSession', { access_token: 'token' });
  const { sync, calls } = recordingSync(store);
  const pushed = await sync.push();
  assert.equal(pushed.ok, true);

  const push = calls.find((call) => call.url.endsWith('/rest/v1/sync_blobs'));
  assert.ok(push, 'the push reached the sync endpoint');
  const row = push.body.find((entry) => entry.store === 'srs' && entry.key === card.id);
  assert.ok(row, 'the review card is the synced value');

  // Every text mark and every planning field really travels...
  for (const value of ['记号甲', 'jì hào jiǎ', 'MARK-EN', 'MARK-ES', 'MARK-EX', 'MARK-FRONT', 'MARK-BACK']) {
    assert.ok(JSON.stringify(row.value).includes(value), `the account receives ${value}`);
  }
  for (const key of ['interval', 'ease', 'reps', 'lapses', 'lastReviewed', 'due']) {
    assert.ok(key in row.value, `the account receives the ${key} field`);
  }

  // ...and the notice shown before importing names exactly those groups.
  for (const phrase of ['texto de las tarjetas', 'hanzi', 'pinyin', 'significados', 'ejemplo', 'caras', 'planificación', 'intervalo', 'facilidad', 'repasos', 'fechas']) {
    assert.ok(NOTICE.includes(phrase), `notice mentions ${phrase}`);
  }
  assert.match(NOTICE, /audios y las imágenes se quedan solo en este aparato/i);
});

test('without an account nothing is sent', async () => {
  const store = createStorage(memoryDriver());
  await store.set('srs', card.id, card);
  const { sync, calls } = recordingSync(store);
  const pushed = await sync.push();
  assert.equal(pushed.ok, false);
  assert.equal(pushed.reason, 'not-signed-in');
  assert.equal(calls.length, 0, 'guest mode makes no request');
});
