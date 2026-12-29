/**
 * media-store.js — the Anki media (mp3, jpg…) and collection records, kept on
 * this device only. Nothing here touches Supabase: the card schedule syncs
 * between devices, the audio and images never leave the browser that imported
 * them (see "sync" notes below). On another device the cards still open, just
 * without sound or pictures, and the review screen says so.
 *
 * Own IndexedDB database `chino-anki` (separate from the app's `chino-app`, so
 * deleting a collection can never touch the review deck):
 *
 *   collections  key = collectionId
 *                { id, name, importedAt, format, models, decks, counts, mediaBytes }
 *   media        key = `${collectionId}\u0000${name}`
 *                { collectionId, name, mime, size, blob }
 *
 * Everything degrades to an in-memory backend when IndexedDB is missing (Node
 * tests, private modes), and `url()` simply returns null when the browser has
 * no createObjectURL — callers already handle "no media on this device".
 *
 * Exports:
 *   createMediaStore({ factory, urlApi }) -> store     (own instance, for tests)
 *   save(collectionId, items, { onProgress }) -> { count, bytes }
 *   has(collectionId, name) -> boolean
 *   getBlob(collectionId, name) -> Blob|null
 *   preload(collectionId, names) -> number of files now cached
 *   url(collectionId, name) -> blob: URL string | null   (synchronous, from cache)
 *   usage(collectionId) -> { count, bytes }
 *   deleteCollection(id) -> { files, bytes }
 *   putCollection(record) / getCollection(id) / listCollections()
 *   persist() -> boolean            (asks navigator.storage for persistence)
 *   revokeAll() / revoke(collectionId)
 */
export const ANKI_DB = 'chino-anki';
export const ANKI_DB_VERSION = 1;
export const COLLECTIONS_STORE = 'collections';
export const MEDIA_STORE = 'media';

const SEP = '\u0000';
const keyOf = (collectionId, name) => `${collectionId}${SEP}${name}`;

/** Minimal in-memory backend with the three methods the store uses. */
export function memoryBackend() {
  const data = new Map(); // store -> Map(key -> value)
  const bucket = (store) => {
    if (!data.has(store)) data.set(store, new Map());
    return data.get(store);
  };
  return {
    name: 'memory',
    async get(store, key) {
      return bucket(store).get(key);
    },
    async put(store, key, value) {
      bucket(store).set(key, value);
      return value;
    },
    async delete(store, key) {
      return bucket(store).delete(key);
    },
    async list(store) {
      return [...bucket(store)].map(([key, value]) => ({ key, value }));
    },
    async byCollection(store, collectionId) {
      return [...bucket(store)]
        .filter(([key, value]) => String(key).startsWith(`${collectionId}${SEP}`) || value?.collectionId === collectionId)
        .map(([, value]) => value);
    },
  };
}

function openDatabase(factory) {
  return new Promise((resolve, reject) => {
    const request = factory.open(ANKI_DB, ANKI_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(COLLECTIONS_STORE)) db.createObjectStore(COLLECTIONS_STORE);
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        const media = db.createObjectStore(MEDIA_STORE);
        media.createIndex('collection', 'collectionId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('anki: cannot open the media database'));
  });
}

/** IndexedDB backend over the `chino-anki` database. */
export function idbBackend(factory) {
  let opening = null;
  const db = () => {
    if (!opening) opening = openDatabase(factory);
    return opening;
  };
  const run = async (store, mode, action) => {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(store, mode);
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error ?? request?.error);
      tx.onabort = () => reject(tx.error ?? new Error('anki: media transaction aborted'));
    });
  };
  return {
    name: 'indexeddb',
    get: (store, key) => run(store, 'readonly', (objectStore) => objectStore.get(key)),
    put: (store, key, value) => run(store, 'readwrite', (objectStore) => objectStore.put(value, key)),
    delete: (store, key) => run(store, 'readwrite', (objectStore) => objectStore.delete(key)),
    list: (store) => {
      // [{ key, value }] like memoryBackend: getAll() alone returns values only.
      return (async () => {
        const database = await db();
        return new Promise((resolve, reject) => {
          const tx = database.transaction(store, 'readonly');
          const objectStore = tx.objectStore(store);
          const keysReq = objectStore.getAllKeys();
          const valuesReq = objectStore.getAll();
          tx.oncomplete = () => {
            const keys = keysReq.result ?? [];
            const values = valuesReq.result ?? [];
            resolve(keys.map((key, index) => ({ key, value: values[index] })));
          };
          tx.onerror = () => reject(tx.error ?? keysReq.error ?? valuesReq.error);
          tx.onabort = () => reject(tx.error ?? new Error('anki: media transaction aborted'));
        });
      })();
    },
    byCollection: (store, collectionId) =>
      run(store, 'readonly', (objectStore) => objectStore.index('collection').getAll(collectionId)),
  };
}

/**
 * A media store bound to one backend. `urlApi` supplies createObjectURL /
 * revokeObjectURL (the browser `URL` object); with none, `url()` returns null.
 */
export function createMediaStore({ factory = globalThis.indexedDB, urlApi = globalThis.URL } = {}) {
  const backend = factory && typeof factory.open === 'function' ? idbBackend(factory) : memoryBackend();
  const cache = new Map(); // `${collectionId}\0${name}` -> blob: URL
  const canBlob = urlApi && typeof urlApi.createObjectURL === 'function';

  const rowsOf = (collectionId) => backend.byCollection(MEDIA_STORE, collectionId);

  /** Saves media rows. `items`: [{ name, bytes | blob, mime }]. */
  const save = async (collectionId, items, { onProgress } = {}) => {
    let count = 0;
    let bytes = 0;
    const list = (items ?? []).filter((item) => item && item.name);
    for (const item of list) {
      const blob =
        item.blob ?? (typeof globalThis.Blob === 'function' ? new globalThis.Blob([item.bytes], { type: item.mime ?? 'application/octet-stream' }) : null);
      if (!blob) continue;
      const size = Number(blob.size ?? item.bytes?.length ?? 0);
      await backend.put(MEDIA_STORE, keyOf(collectionId, item.name), {
        collectionId,
        name: item.name,
        mime: item.mime ?? blob.type ?? 'application/octet-stream',
        size,
        blob,
      });
      count += 1;
      bytes += size;
      if (typeof onProgress === 'function') onProgress({ done: count, total: list.length, name: item.name });
    }
    return { count, bytes };
  };

  const getBlob = async (collectionId, name) => {
    const row = await backend.get(MEDIA_STORE, keyOf(collectionId, name));
    return row?.blob ?? null;
  };

  const has = async (collectionId, name) => (await backend.get(MEDIA_STORE, keyOf(collectionId, name))) !== undefined;

  /** Turns one row into a cached blob: URL (revoking the previous one). */
  const remember = (collectionId, name, blob) => {
    const key = keyOf(collectionId, name);
    if (cache.has(key)) return cache.get(key);
    if (!canBlob || !blob) return null;
    const objectUrl = urlApi.createObjectURL(blob);
    cache.set(key, objectUrl);
    return objectUrl;
  };

  /** Loads the given names into the URL cache; returns how many are ready. */
  const preload = async (collectionId, names) => {
    let ready = 0;
    for (const name of new Set(names ?? [])) {
      if (cache.has(keyOf(collectionId, name))) {
        ready += 1;
        continue;
      }
      const blob = await getBlob(collectionId, name);
      if (blob && remember(collectionId, name, blob)) ready += 1;
    }
    return ready;
  };

  /** Synchronous: the cached blob: URL for a file, or null (not loaded / absent). */
  const url = (collectionId, name) => cache.get(keyOf(collectionId, name)) ?? null;

  const usage = async (collectionId) => {
    const rows = await rowsOf(collectionId);
    return { count: rows.length, bytes: rows.reduce((sum, row) => sum + Number(row.size ?? 0), 0) };
  };

  /** Raw media rows of one collection (used to roll back a cancelled import). */
  const rows = (collectionId) => rowsOf(collectionId);

  /** Writes back one raw row captured with `rows` (rollback support). */
  const putRow = (row) => backend.put(MEDIA_STORE, keyOf(row.collectionId, row.name), row);

  /** Deletes one media file of a collection and drops its cached URL. */
  const remove = async (collectionId, name) => {
    const key = keyOf(collectionId, name);
    const existed = await backend.delete(MEDIA_STORE, key);
    const objectUrl = cache.get(key);
    if (objectUrl !== undefined) {
      try {
        urlApi?.revokeObjectURL?.(objectUrl);
      } catch {
        /* already revoked */
      }
      cache.delete(key);
    }
    return existed;
  };

  const revoke = (collectionId) => {
    for (const [key, objectUrl] of cache) {
      if (key.startsWith(`${collectionId}${SEP}`)) {
        try {
          urlApi?.revokeObjectURL?.(objectUrl);
        } catch {
          /* already revoked */
        }
        cache.delete(key);
      }
    }
  };

  const revokeAll = () => {
    for (const objectUrl of cache.values()) {
      try {
        urlApi?.revokeObjectURL?.(objectUrl);
      } catch {
        /* already revoked */
      }
    }
    cache.clear();
  };

  /** Deletes every media file of one collection plus its record. */
  const deleteCollection = async (collectionId) => {
    const { count, bytes } = await usage(collectionId);
    for (const row of await rowsOf(collectionId)) await backend.delete(MEDIA_STORE, keyOf(collectionId, row.name));
    await backend.delete(COLLECTIONS_STORE, collectionId);
    revoke(collectionId);
    return { files: count, bytes };
  };

  const putCollection = (record) => backend.put(COLLECTIONS_STORE, record.id, record);
  const getCollection = (id) => backend.get(COLLECTIONS_STORE, id);
  /** Drops only the collection record (media rows stay: rollback support). */
  const removeCollection = (id) => backend.delete(COLLECTIONS_STORE, id);
  const listCollections = async () => (await backend.list(COLLECTIONS_STORE)).map(({ value }) => value);

  /** Asks the browser to keep this data (no eviction). Never throws. */
  const persist = async () => {
    try {
      const storageManager = globalThis.navigator?.storage;
      if (!storageManager?.persist) return false;
      return Boolean(await storageManager.persist());
    } catch {
      return false;
    }
  };

  return { backend: backend.name, save, getBlob, has, preload, url, usage, rows, putRow, remove, deleteCollection, revoke, revokeAll,
    putCollection, getCollection, removeCollection, listCollections, persist };
}

const shared = createMediaStore();

export const isBrowserStore = shared.backend === 'indexeddb';
export const save = (...args) => shared.save(...args);
export const getBlob = (...args) => shared.getBlob(...args);
export const has = (...args) => shared.has(...args);
export const preload = (...args) => shared.preload(...args);
export const url = (...args) => shared.url(...args);
export const usage = (...args) => shared.usage(...args);
export const rows = (...args) => shared.rows(...args);
export const putRow = (...args) => shared.putRow(...args);
export const remove = (...args) => shared.remove(...args);
export const deleteCollection = (...args) => shared.deleteCollection(...args);
export const putCollection = (...args) => shared.putCollection(...args);
export const getCollection = (...args) => shared.getCollection(...args);
export const listCollections = (...args) => shared.listCollections(...args);
export const persist = (...args) => shared.persist(...args);
export const revokeAll = (...args) => shared.revokeAll(...args);
