// Regression test: dictionary lookup uses levels.json index, not level files
// Run with `npm test` or `node --test tests/hsk-levels-index.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupTag, resetHskCache, loadLevel } from '../src/hsk-levels.js';
import { configure, resetCache } from '../src/data-url.js';

const ORIGINAL_FETCH = globalThis.fetch;

// Mock index: h = hanzi -> 3.0 level, c = changed-from-2.0 levels,
// s = base64 bitmap over the keys of h marking words that were in 2.0 at the
// SAME level. Here 好/银行/猫 existed in 2.0 at the same level; 一些/镶 are new;
// 那些 changed (2 -> 1, in c).
const MOCK_H = { '好': 1, '银行': 3, '猫': 1, '一些': 1, '镶': 7, '那些': 1 };
const MOCK_C = { '那些': 2 };
const MOCK_S = bitmapOf(Object.keys(MOCK_H), ['好', '银行', '猫']);

/** Build the same-level bitmap the way build-hsk30.mjs does. */
function bitmapOf(keys, sameWords) {
  const same = new Set(sameWords);
  const bits = new Uint8Array(Math.ceil(keys.length / 8));
  keys.forEach((k, i) => { if (same.has(k)) bits[i >> 3] |= 1 << (i & 7); });
  return Buffer.from(bits).toString('base64');
}

function setupFetchMock() {
  const fetchLog = [];
  globalThis.fetch = async (url, opts) => {
    fetchLog.push({ url: String(url), opts });
    // Return mock responses based on URL
    const urlStr = String(url);
    if (urlStr.includes('/levels.json') || urlStr.includes('levels.json')) {
      return new Response(JSON.stringify({ h: MOCK_H, c: MOCK_C, s: MOCK_S }), { ok: true, status: 200 });
    }
    if (urlStr.includes('/hsk30/') && urlStr.includes('.json') && !urlStr.includes('levels.json')) {
      // This should NOT be called for dictionary lookups
      throw new Error(`UNEXPECTED FETCH: level file requested: ${urlStr}`);
    }
    // Default mock for other requests
    return new Response(JSON.stringify({ items: [] }), { ok: true, status: 200 });
  };
  return fetchLog;
}

function restoreFetch() {
  globalThis.fetch = ORIGINAL_FETCH;
}

test('lookupTag uses levels.json index and does NOT fetch level files', async () => {
  resetHskCache();
  resetCache();
  configure({ base: 'http://localhost/data/' });
  
  const fetchLog = setupFetchMock();
  
  try {
    // Test the four words mentioned in the task
    const tag好 = await lookupTag('好', '3.0');
    const tag银行 = await lookupTag('银行', '3.0');
    const tag猫 = await lookupTag('猫', '3.0');
    const tag一些 = await lookupTag('一些', '3.0');
    const tag镶 = await lookupTag('镶', '3.0');
    const tag那些 = await lookupTag('那些', '3.0');

    // Verify correct levels
    assert.equal(tag好?.level, 1, '好 should be level 1');
    assert.equal(tag银行?.level, 3, '银行 should be level 3');
    assert.equal(tag猫?.level, 1, '猫 should be level 1');
    assert.equal(tag一些?.level, 1, '一些 should be level 1');
    assert.equal(tag镶?.level, '7-9', '镶 should be level 7-9');

    // Words that already existed in HSK 2.0 at the SAME level must NOT be
    // labelled "nuevo en 3.0": old === their 3.0 level.
    assert.equal(tag好?.old, 1, '好 existed in HSK 2.0 at level 1');
    assert.equal(tag银行?.old, 3, '银行 existed in HSK 2.0 at level 3');
    assert.equal(tag猫?.old, 1, '猫 existed in HSK 2.0 at level 1');
    // 一些 and 镶 are genuinely new in 3.0 -> old null.
    assert.equal(tag一些?.old, null, '一些 is new in 3.0 (old null)');
    assert.equal(tag镶?.old, null, '镶 is new in 3.0 (old null)');

    // Words that changed level keep their old 2.0 level.
    assert.equal(tag那些?.old, 2, '那些 should have old level 2');
    
    // Verify ONLY levels.json was fetched, no level files
    const levelFileFetches = fetchLog.filter(f => 
      f.url.includes('/hsk30/') && f.url.match(/\/[1-6]\.json$|\/7-9\.json$/)
    );
    assert.equal(levelFileFetches.length, 0, `No level files should be fetched, but got: ${levelFileFetches.map(f => f.url).join(', ')}`);
    
    const indexFetches = fetchLog.filter(f => f.url.includes('levels.json'));
    assert.ok(indexFetches.length >= 1, 'levels.json should be fetched at least once');
    
  } finally {
    restoreFetch();
    resetHskCache();
    resetCache();
  }
});

test('lookupTag returns correct old level for words that changed from 2.0', async () => {
  resetHskCache();
  resetCache();
  configure({ base: 'http://localhost/data/' });
  
  const fetchLog = setupFetchMock();
  
  try {
    const tag那些 = await lookupTag('那些', '3.0');
    assert.equal(tag那些?.level, 1, '那些 level should be 1');
    assert.equal(tag那些?.old, 2, '那些 old level should be 2');
  } finally {
    restoreFetch();
    resetHskCache();
    resetCache();
  }
});

test('lookupTag returns null for unknown hanzi', async () => {
  resetHskCache();
  resetCache();
  configure({ base: 'http://localhost/data/' });
  
  const fetchLog = setupFetchMock();
  
  try {
    const tag = await lookupTag('不存在的字', '3.0');
    assert.equal(tag, null, 'Unknown hanzi should return null');
  } finally {
    restoreFetch();
    resetHskCache();
    resetCache();
  }
});