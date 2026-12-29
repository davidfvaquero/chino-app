/**
 * sqlite.js — loads the vendored SQLite engine (sql.js, WebAssembly) lazily.
 *
 * Nothing here runs at app start: the module is imported only when a package is
 * opened. Files live in `public/vendor/` and are copied to `/vendor/` by the
 * build, so no CDN and no npm runtime dependency is involved.
 *
 *   Node:  require()s `vendor/sql-wasm.js` and reads the .wasm from disk.
 *   Browser: injects the same same-origin script once, then fetches the .wasm.
 *
 * Exports: loadSqlite({ base }), loadZstd({ base })
 */
const sqliteCache = new Map();
/** In-flight browser script load, per URL: concurrent opens share it. */
const scriptLoads = new Map();
let zstdModule = null;

const isNodeRuntime = () =>
  typeof process !== 'undefined' &&
  !!process.versions?.node &&
  typeof window === 'undefined' &&
  typeof document === 'undefined';

/** Directory holding sql-wasm.js / fzstd.mjs, relative to this module. */
function vendorBase(base) {
  if (base) return new URL(base, import.meta.url);
  return new URL(isNodeRuntime() ? '../../public/vendor/' : '../../vendor/', import.meta.url);
}

/** zstd decompressor (`decompress(Uint8Array)`), from the vendored fzstd. */
export async function loadZstd({ base } = {}) {
  if (!zstdModule) {
    zstdModule = await import(new URL('fzstd.mjs', vendorBase(base)).href);
    if (typeof zstdModule.decompress !== 'function') {
      throw new Error('anki: fzstd did not export decompress()');
    }
  }
  return zstdModule;
}

/**
 * Initialises sql.js and returns its `Database` constructor wrapper:
 * `{ Database }` is a sql.js SQL module object (`new SQL.Database(bytes)`).
 */
export async function loadSqlite({ base } = {}) {
  const dir = vendorBase(base);
  const key = dir.href;
  // The cache holds the in-flight PROMISE, not the finished module: two opens
  // at once share one download/init. A failure drops it so a retry starts over.
  if (!sqliteCache.has(key)) {
    const pending = initSqlite(dir).catch((error) => {
      sqliteCache.delete(key);
      throw error;
    });
    sqliteCache.set(key, pending);
  }
  return sqliteCache.get(key);
}

/** Actually loads and initialises sql.js for one vendor directory. */
async function initSqlite(dir) {
  if (isNodeRuntime()) {
    // package.json says `type: module`, so the CommonJS build must keep a .cjs
    // extension for Node's require(); the browser loads the same code as .js.
    const { createRequire } = await import('node:module');
    const fs = await import('node:fs');
    const require = createRequire(import.meta.url);
    const initSqlJs = require(new URL('sql-wasm.cjs', dir).pathname);
    if (typeof initSqlJs !== 'function') throw new Error('anki: vendor/sql-wasm.cjs did not export initSqlJs');
    const wasmBinary = fs.readFileSync(new URL('sql-wasm.wasm', dir));
    return initSqlJs({ wasmBinary });
  }

  if (typeof document === 'undefined') {
    throw new Error('anki: SQLite needs a browser document or Node');
  }
  if (typeof globalThis.initSqlJs !== 'function') {
    const url = new URL('sql-wasm.js', dir).href;
    // One shared promise per URL: two cards opened at once load the script
    // once. On error the element is removed and the promise forgotten, so a
    // retry after the network comes back really starts another download.
    if (!scriptLoads.has(url)) {
      const load = new Promise((resolve, reject) => {
        if (globalThis.initSqlJs) return resolve();
        const script = document.createElement('script');
        script.src = url;
        script.async = true;
        script.addEventListener('load', () => resolve(), { once: true });
        script.addEventListener('error', () => {
          script.remove();
          reject(new Error(`anki: could not load ${url}`));
        }, { once: true });
        document.head.append(script);
      });
      scriptLoads.set(url, load);
      load.catch(() => scriptLoads.delete(url));
    }
    await scriptLoads.get(url);
  }
  return globalThis.initSqlJs({ locateFile: (name) => new URL(name, dir).href });
}
