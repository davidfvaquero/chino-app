// Regression test: dictionary lookup uses levels.json index, not level files
// Run with `npm test` or `node --test tests/hsk-levels-index.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupTag, resetHskCache, loadLevel } from '../src/hsk-levels.js';
import { configure, resetCache } from '../src/data-url.js';

const ORIGINAL_FETCH = globalThis.fetch;

function setupFetchMock() {
  const fetchLog = [];
  globalThis.fetch = async (url, opts) => {
    fetchLog.push({ url: String(url), opts });
    // Return mock responses based on URL
    const urlStr = String(url);
    if (urlStr.includes('/levels.json') || urlStr.includes('levels.json')) {
      return new Response(JSON.stringify({
        h: { '好': 1, '银行': 3, '猫': 1, '镶': 7, '那些': 1 },
        c: { '那些': 2 }
      }), { ok: true, status: 200 });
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
    const tag镶 = await lookupTag('镶', '3.0');
    const tag那些 = await lookupTag('那些', '3.0');
    
    // Verify correct levels
    assert.equal(tag好?.level, 1, '好 should be level 1');
    assert.equal(tag银行?.level, 3, '银行 should be level 3');
    assert.equal(tag猫?.level, 1, '猫 should be level 1');
    assert.equal(tag镶?.level, '7-9', '镶 should be level 7-9');
    
    // Verify old level for words that changed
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