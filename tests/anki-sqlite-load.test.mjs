/**
 * anki-sqlite-load.test.mjs — the browser loader: a failed script download must
 * be retryable without reloading the page, and concurrent opens share it.
 * The DOM is a minimal fake; no real browser is involved.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSqlite } from '../src/anki/sqlite.js';

function fakeDom() {
  const appended = [];
  const document = {
    createElement() {
      const listeners = {};
      const element = {
        src: '',
        removed: false,
        addEventListener(name, handler) {
          listeners[name] = handler;
        },
        remove() {
          element.removed = true;
        },
        fire(name) {
          listeners[name]?.();
        },
      };
      return element;
    },
    head: { append: (element) => appended.push(element) },
    scripts: [],
  };
  return { document, appended };
}

test('a failed sql-wasm download removes the element and the next open retries', async () => {
  const previous = { window: globalThis.window, document: globalThis.document, initSqlJs: globalThis.initSqlJs };
  const { document, appended } = fakeDom();
  globalThis.window = {};
  globalThis.document = document;
  try {
    const first = loadSqlite({ base: './fake-vendor/' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(appended.length, 1, 'one script element');
    appended[0].fire('error');
    await assert.rejects(first, /could not load/);
    assert.equal(appended[0].removed, true, 'failed element is gone');

    // Network back: a second open injects a NEW script instead of waiting on
    // a load/error event that already happened.
    const second = loadSqlite({ base: './fake-vendor/' });
    assert.equal(appended.length, 2, 'retry downloaded the script again');
    globalThis.initSqlJs = async () => ({ Database: class FakeDatabase {} });
    appended[1].fire('load');
    const sql = await second;
    assert.equal(typeof sql.Database, 'function');
  } finally {
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.initSqlJs === undefined) delete globalThis.initSqlJs; else globalThis.initSqlJs = previous.initSqlJs;
  }
});

test('two concurrent opens share one script load', async () => {
  const previous = { window: globalThis.window, document: globalThis.document, initSqlJs: globalThis.initSqlJs };
  const { document, appended } = fakeDom();
  globalThis.window = {};
  globalThis.document = document;
  try {
    const a = loadSqlite({ base: './shared-vendor/' });
    const b = loadSqlite({ base: './shared-vendor/' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(appended.length, 1, 'only one script element');
    globalThis.initSqlJs = async () => ({ Database: class SharedDatabase {} });
    appended[0].fire('load');
    const [sqlA, sqlB] = await Promise.all([a, b]);
    assert.equal(sqlA, sqlB, 'both callers get the same module');
  } finally {
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.initSqlJs === undefined) delete globalThis.initSqlJs; else globalThis.initSqlJs = previous.initSqlJs;
  }
});
