/**
 * backup.js — pure logic for backing up / restoring ALL app data.
 * No DOM, no UI, no direct storage access: everything goes through
 * src/storage.js (list/get/set/remove), so it runs in Node.
 *
 *   exportAll(storage?)                -> { app, version, exportedAt, stores }
 *   validate(obj)                      -> { ok, error? }        (strict)
 *   importAll(obj, { mode }, storage?) -> { imported, skipped }
 *
 * Backup protection (docs/REVIEW-app-chino.md C2):
 *   requestPersistentStorage(nav?, db?)  -> boolean (asks the browser to keep data)
 *   getPersistentState(db?)              -> boolean (last answer, stored in meta)
 *   markBackupTaken(at?, db?) / getLastBackupAt(db?)
 *   backupAgeDays(lastAt, now?)          -> number | null
 *   backupReminder(lastAt, now?, {hasData}) -> { due, days }
 *   saveBackup(data, { filename, share }) -> 'shared' | 'downloaded' (DOM only)
 *
 * `stores` holds one plain object { key: value } per store
 * (meta, settings, srs, progress, gamification).
 *
 * importAll validates the WHOLE object first and only then writes; if a write
 * fails it undoes the ones already applied, so a bad file never leaves the app
 * half-imported.
 *
 * Merge mode keeps, per key, the value with the newer timestamp
 * (lastReviewed | addedAt | unlockedAt | updatedAt); without a clock the local
 * value wins.
 */
import storage, { STORES } from './storage.js';
import { isSecret } from './secrets.js';

export const APP_NAME = 'chino-app';
/** Bump when the exported shape changes; older files are then rejected. */
export const EXPORT_VERSION = 1;
export { STORES as BACKUP_STORES };

/** Keys that must never leave the device (secrets / device session). */
const isPrivate = (store, key) => isSecret(store, key);

/** Read one store into a plain { key: value } object (private keys excluded). */
async function readStore(store, db) {
  const out = {};
  for (const { key, value } of await db.list(store)) {
    if (isPrivate(store, key)) continue;
    out[key] = value;
  }
  return out;
}

/** Everything the app persists, as one JSON-serializable object. */
export async function exportAll(db = storage) {
  const stores = {};
  for (const store of STORES) stores[store] = await readStore(store, db);
  return { app: APP_NAME, version: EXPORT_VERSION, exportedAt: Date.now(), stores };
}

/** Rejects anything that is not a well-formed export (strict, no coercion). */
export function validate(obj) {
  const fail = (error) => ({ ok: false, error });
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fail('export.invalidType');
  if (obj.app !== APP_NAME) return fail('export.wrongApp');
  if (obj.version !== EXPORT_VERSION) return fail('export.unknownVersion');
  if (typeof obj.exportedAt !== 'number' || !(obj.exportedAt > 0)) return fail('export.badTimestamp');
  if (!obj.stores || typeof obj.stores !== 'object' || Array.isArray(obj.stores)) {
    return fail('export.missingStores');
  }
  for (const [name, data] of Object.entries(obj.stores)) {
    if (!STORES.includes(name)) return fail('export.unknownStore');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('export.storeNotObject');
    for (const value of Object.values(data)) {
      try {
        if (JSON.stringify(value) === undefined) return fail('export.nonSerializableValue');
      } catch {
        return fail('export.nonSerializableValue');
      }
    }
  }
  return { ok: true };
}

/** The clock a stored value carries; null when it has none. */
function stamp(value) {
  if (!value || typeof value !== 'object') return null;
  for (const field of ['lastReviewed', 'addedAt', 'unlockedAt', 'updatedAt']) {
    if (typeof value[field] === 'number') return value[field];
  }
  return null;
}

/** Which of two values for the same key survives a merge. */
function newer(existing, incoming) {
  const a = stamp(existing);
  const b = stamp(incoming);
  if (a === null || b === null) return existing; // no clock: keep local data
  return b > a ? incoming : existing;
}

/**
 * Import a validated export.
 * @param {object} obj export object
 * @param {{mode?: 'replace'|'merge'}} [options] replace wipes the matching stores
 * @param {object} [db] storage instance (tests pass an in-memory one)
 */
export async function importAll(obj, { mode = 'replace' } = {}, db = storage) {
  if (mode !== 'replace' && mode !== 'merge') throw new Error('import.badMode');
  const check = validate(obj);
  if (!check.ok) throw new Error(check.error);

  // Plan every write BEFORE touching storage.
  const writes = []; // { store, key, value? , remove? }
  let imported = 0;
  let skipped = 0;
  // Read before the plan wipes it: a replace import deletes every meta key.
  const previousBackupAt = await db.get('meta', LAST_BACKUP_KEY).catch(() => null);

  for (const store of STORES) {
    const incoming = obj.stores[store] ?? {};
    if (mode === 'replace') {
      const keep = new Set(Object.keys(incoming));
      for (const { key } of await db.list(store)) {
        if (!keep.has(key) && !isPrivate(store, key)) writes.push({ store, key, remove: true });
      }
      for (const [key, value] of Object.entries(incoming)) {
        if (isPrivate(store, key)) continue;
        writes.push({ store, key, value });
        imported += 1;
      }
    } else {
      for (const [key, value] of Object.entries(incoming)) {
        if (isPrivate(store, key)) continue;
        const existing = await db.get(store, key);
        if (existing === undefined || newer(existing, value) === value) {
          writes.push({ store, key, value });
          imported += 1;
        } else {
          skipped += 1;
        }
      }
    }
  }

  // Apply, remembering the previous value so a failure can be undone.
  const applied = [];
  try {
    for (const write of writes) {
      applied.push({ store: write.store, key: write.key, previous: await db.get(write.store, write.key) });
      if (write.remove) await db.remove(write.store, write.key);
      else await db.set(write.store, write.key, write.value);
    }
  } catch (err) {
    for (let i = applied.length - 1; i >= 0; i -= 1) {
      const { store, key, previous } = applied[i];
      try {
        if (previous === undefined) await db.remove(store, key);
        else await db.set(store, key, previous);
      } catch {
        /* best effort: keep unwinding */
      }
    }
    throw err;
  }

  // Restoring a file also counts as a backup: the progress it holds is safe on
  // disk now. The date only moves forward (replace mode wipes meta, so write it
  // back even when the file is older).
  const known = typeof obj.exportedAt === 'number' ? obj.exportedAt : null;
  if (known) {
    const when = Math.max(known, typeof previousBackupAt === 'number' ? previousBackupAt : 0);
    try {
      await db.set('meta', LAST_BACKUP_KEY, when);
    } catch {
      /* the import itself succeeded; the date is only a reminder */
    }
  }

  return { imported, skipped };
}

/* ------------------------------------------------- protecting the progress -- */

/** meta key holding when the last backup file was made (ms since epoch). */
export const LAST_BACKUP_KEY = 'lastBackup';
/** meta key holding whether the browser granted persistent storage. */
export const PERSISTED_KEY = 'storagePersisted';
/** Warn on Home when the last backup is older than this many days. */
export const BACKUP_REMINDER_DAYS = 7;
const DAY_MS = 86400000;

/** Record that a backup file has just been written (or shared). */
export async function markBackupTaken(at = Date.now(), db = storage) {
  const when = Number(at) > 0 ? Number(at) : Date.now();
  await db.set('meta', LAST_BACKUP_KEY, when);
  return when;
}

/** When the last backup was made (ms), or null when there never was one. */
export async function getLastBackupAt(db = storage) {
  const value = await db.get('meta', LAST_BACKUP_KEY);
  return typeof value === 'number' && value > 0 ? value : null;
}

/** Whole days since `lastAt`; null when there is no backup date. */
export function backupAgeDays(lastAt, now = Date.now()) {
  if (typeof lastAt !== 'number' || !(lastAt > 0)) return null;
  return Math.max(0, Math.floor((Number(now) - lastAt) / DAY_MS));
}

/**
 * Should Home remind the user to save a copy?
 * `hasData` false on a fresh install: nothing to lose, so no nagging.
 * @returns {{due: boolean, days: number|null}} days = null means "never".
 */
export function backupReminder(lastAt, now = Date.now(), { hasData = true } = {}) {
  const days = backupAgeDays(lastAt, now);
  return { due: !!hasData && (days === null || days > BACKUP_REMINDER_DAYS), days };
}

/**
 * Ask the browser to keep our IndexedDB data (Safari evicts sites that are not
 * installed after 7 days idle; Chrome when the disk is full). Answers are kept
 * in meta so Settings can show them. Never throws.
 * @returns {Promise<boolean>} granted
 */
export async function requestPersistentStorage(nav = globalThis.navigator, db = storage) {
  const api = nav?.storage;
  let granted = false;
  try {
    if (typeof api?.persisted === 'function') granted = (await api.persisted()) === true;
    if (!granted && typeof api?.persist === 'function') granted = (await api.persist()) === true;
  } catch {
    granted = false;
  }
  try {
    await db.set('meta', PERSISTED_KEY, granted);
  } catch {
    /* a storage that cannot record the answer must not break boot */
  }
  return granted;
}

/** Last known answer to requestPersistentStorage() (false when never asked). */
export async function getPersistentState(db = storage) {
  return (await db.get('meta', PERSISTED_KEY)) === true;
}

/** Trigger a browser download for a Blob (DOM only). */
export function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoking straight away cancels the download in some Safari versions.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Save an export with one tap: share sheet when the device has one (Web Share
 * with files), a plain download otherwise.
 * @returns {Promise<'shared'|'downloaded'>} AbortError when the user closes the
 * share sheet without choosing (the caller then leaves the reminder in place).
 */
export async function saveBackup(data, { filename = 'chino-app-backup.json', share = true } = {}) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const nav = globalThis.navigator;
  let canShare = false;
  if (share && typeof nav?.share === 'function' && typeof nav?.canShare === 'function') {
    try {
      canShare = nav.canShare({ files: [new File([blob], filename, { type: 'application/json' })] });
    } catch {
      canShare = false;
    }
  }
  if (canShare) {
    const file = new File([blob], filename, { type: 'application/json' });
    try {
      await nav.share({ files: [file], title: filename });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      /* share failed for another reason: fall back to a download */
    }
  }
  downloadFile(blob, filename);
  return 'downloaded';
}
