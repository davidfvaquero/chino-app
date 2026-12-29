/**
 * package.js — read any Anki package (.apkg / .colpkg) without a browser UI.
 *
 * Pure logic: no DOM, no app storage. The only environment touch is loading the
 * vendored SQLite engine (src/anki/sqlite.js), which builds lazily.
 *
 * Supports every package version Anki writes:
 *   legacy 1: `collection.anki2` + `media` JSON map
 *   legacy 2: `collection.anki21` (schema 11, zstd only inside media files? no)
 *   latest:   `collection.anki21b` (schema 18, the whole DB zstd-compressed) +
 *             `meta` protobuf + `media` protobuf, media files also zstd
 * When several collections are present the newest wins, so the 50 KB dummy
 * `collection.anki2` that new packages carry is ignored.
 *
 * `readAnkiPackage` never throws: malformed input comes back as
 * `{ ok: false, error: { code, message } }` with a stable code, and no data.
 *
 * Exports:
 *   readAnkiPackage(input, options) -> Promise<result>
 *   sm2FromCard(card, {crt}) -> planning in src/srs.js terms
 *   stripAnki(html) / decodeEntities(text)   (from html.js)
 *   mediaMime(name)
 *   ANKI_ERROR_CODES
 *
 * result = {
 *   ok: true,
 *   format: 'anki21b' | 'anki21' | 'anki2',
 *   schemaVersion, crt (seconds), crtMs, conf,
 *   decks, models, notes, cards, revlog,
 *   media: { [originalName]: { entry, size, mime, compressed, sha1 } },
 *   readMedia(name) -> Promise<Uint8Array>,
 *   resetBudget()            starts a new read pass (retry of the same import),
 *   stats: { decks, models, notes, cards, revlog, media }
 * }
 *
 * options: `{ maxBytes, base, mediaBytes }`. `base` overrides the vendor dir
 * (tests), `mediaBytes: true` fills `media[name].bytes` eagerly.
 */
import { openZip, ZipError, DEFAULT_MAX_OUTPUT_BYTES } from './zip.js';
import { decodeMeta, decodeMediaEntries, readFields, PbError } from './protobuf.js';
import { stripAnki, decodeEntities } from './html.js';
import { loadSqlite, loadZstd } from './sqlite.js';

export { stripAnki, decodeEntities };

export const DAY_MS = 86_400_000;
export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
/** Anki rolls the study day over at 04:00 local time. */
export const ROLLOVER_HOUR = 4;

/** Epoch ms of the rollover boundary (04:00 local) of the local day of `ms`. */
function rolloverMs(ms, hour = ROLLOVER_HOUR) {
  const value = Number(ms);
  const date = new Date(value);
  date.setHours(hour, 0, 0, 0);
  if (date.getTime() > value) date.setDate(date.getDate() - 1);
  return date.getTime();
}

/**
 * Anki day number of `ms` relative to the collection creation `crtMs`, using
 * a local rollover hour (04:00 by default). Both arguments are epoch ms.
 * Inverse of msOfDay(), DST-safe (local calendar days, not fixed 24 h).
 */
export function dayOf(ms, crtMs, rolloverHour = ROLLOVER_HOUR) {
  return Math.round((rolloverMs(ms, rolloverHour) - rolloverMs(crtMs, rolloverHour)) / DAY_MS);
}

/** Epoch ms of the rollover boundary of Anki day `day` counted from `crtMs`. */
export function msOfDay(day, crtMs, rolloverHour = ROLLOVER_HOUR) {
  const date = new Date(rolloverMs(crtMs, rolloverHour));
  date.setDate(date.getDate() + Number(day));
  return date.getTime();
}

/**
 * Review-time encoding shared by the exporter and the importers.
 *
 * Anki's `revlog.id` is epoch MILLISECONDS, so that is what we write: the id
 * carries the real instant in the standard unit and Anki reads it as-is. Two
 * reviews that land in the same millisecond get the minimum one-millisecond
 * shift (`n`), which keeps the PRIMARY KEY unique without changing the unit.
 * Packages written by older versions of this app used `ms * 1000 + n`; those
 * ids (>= 1e14) are still read back as milliseconds.
 */
export function revlogIdFor(ms, n = 0) {
  return Math.round(Number(ms)) + Math.max(0, Number(n) || 0);
}

/** Epoch ms encoded in a revlog id, from either Anki or this app. */
export function revlogTimeOf(id) {
  const value = Number(id);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1e14) return Math.floor(value / 1000); // legacy `ms * 1000 + n`
  return value > 1e11 ? value : value * 1000;
}

export const ANKI_ERROR_CODES = [
  'not-a-zip', 'zip64', 'too-large', 'bad-entry', 'bad-protobuf', 'inflate-failed',
  'inflate-unsupported', 'unsupported-version', 'no-collection', 'empty-db',
  'sqlite-failed', 'media-failed', 'zstd-failed', 'cancelled',
];

const COLLECTIONS = [
  { entry: 'collection.anki21b', format: 'anki21b', schemaVersion: 18 },
  { entry: 'collection.anki21', format: 'anki21', schemaVersion: 11 },
  { entry: 'collection.anki2', format: 'anki2', schemaVersion: 11 },
];

const MEDIA_MIME = {
  mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
};

/** MIME type by file extension, for the media map. */
export function mediaMime(name) {
  const extension = String(name).split('.').pop()?.toLowerCase() ?? '';
  return MEDIA_MIME[extension] ?? 'application/octet-stream';
}

const asText = (value) => (value === null || value === undefined ? '' : String(value));

/** Parse a JSON column, returning the fallback instead of throwing. */
function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

const tagList = (value) => asText(value).split(/\s+/).filter(Boolean);

const failure = (code, message) => ({ ok: false, error: { code, message } });

function tableNames(db) {
  const result = db.exec('SELECT name FROM sqlite_master WHERE type = ?', ['table']);
  return result[0]?.values?.flat().map(String) ?? [];
}

/** Rows as plain objects, one object per row. */
function rows(db, sql) {
  const result = db.exec(sql);
  if (!result[0]) return [];
  const { columns, values } = result[0];
  return values.map((row) => {
    const out = {};
    columns.forEach((column, index) => {
      out[column] = row[index];
    });
    return out;
  });
}

/** Column names of a table, empty array when the table does not exist. */
function columnNames(db, table) {
  try {
    const statement = db.prepare(`SELECT * FROM ${table}`);
    const names = statement.getColumnNames();
    statement.free();
    return names;
  } catch {
    return [];
  }
}

/** Decks: plain rows (schema 18) or the col.decks JSON object (schema 11). */
function readDecks(db, tables, col) {
  const source = tables.includes('decks')
    ? rows(db, 'SELECT id, name FROM decks').map((row) => ({ id: Number(row.id), name: asText(row.name) }))
    : Object.entries(parseJson(col?.decks, {})).map(([id, deck]) => ({
        id: Number(deck?.id ?? id),
        name: asText(deck?.name),
      }));
  return source
    .filter((deck) => deck.name)
    .map((deck) => {
      const path = deck.name.split('::').filter(Boolean);
      return { ...deck, path, parent: path.length > 1 ? path.slice(0, -1).join('::') : null };
    })
    .sort((a, b) => a.id - b.id);
}

/**
 * Model/template config: schema 11 stores JSON text, schema 18 stores a
 * protobuf blob. Both are decoded here; an unknown blob yields {} so the
 * model is flagged as unsupported instead of importing empty faces.
 *
 *   Notetype.Config { kind = 1 (varint); css = 3 (string) }
 *   Template.Config { q_format = 1; a_format = 2 }
 */
const NOTETYPE_CONFIG = { 1: 'kind', 3: 'css' };
const TEMPLATE_CONFIG = { 1: 'qfmt', 2: 'afmt' };

function configOf(value, fields) {
  if (value === null || value === undefined || value === '') return {};
  if (typeof value === 'string') return parseJson(value, {}) ?? {};
  if (typeof value === 'object' && value.byteLength !== undefined) {
    try {
      const out = {};
      for (const item of readFields(value)) {
        const key = fields[item.field];
        if (!key) continue;
        if (item.wire === 2) out[key] = new TextDecoder('utf-8').decode(item.bytes);
        else if (item.wire === 0) out[key] = item.int;
      }
      return out;
    } catch {
      return {};
    }
  }
  return {};
}

/** One template from a row/JSON object. */
function templateOf(template, ord) {
  const config = configOf(template.config, TEMPLATE_CONFIG);
  return {
    name: asText(template.name ?? config.name),
    ord: Number(template.ord ?? ord ?? 0),
    qfmt: asText(template.qfmt ?? config.qfmt),
    afmt: asText(template.afmt ?? config.afmt),
  };
}

/** True when the faces cannot be rendered from what the reader understood. */
function modelIsUnsupported(model) {
  const templates = model.templates ?? [];
  return templates.length === 0 || templates.some((template) => !template.qfmt.trim() || !template.afmt.trim());
}

/** Note types: schema 18 tables (notetypes/fields/templates) or col.models JSON. */
function readModels(db, tables, col) {
  if (tables.includes('notetypes')) {
    const fields = tables.includes('fields') ? rows(db, 'SELECT * FROM fields') : [];
    const templates = tables.includes('templates') ? rows(db, 'SELECT * FROM templates') : [];
    const models = rows(db, 'SELECT * FROM notetypes')
      .map((notetype) => {
        const config = configOf(notetype.config, NOTETYPE_CONFIG);
        const id = Number(notetype.id);
        const kind = Number(notetype.kind ?? config.kind ?? 0) === 1 ? 'cloze' : 'normal';
        const own = (list) => list
          .filter((row) => Number(row.ntid) === id)
          .sort((a, b) => Number(a.ord ?? 0) - Number(b.ord ?? 0));
        return {
          id,
          name: asText(notetype.name),
          kind,
          fields: own(fields).map((field, index) => {
            const fieldConfig = parseJson(field.config, {});
            return { name: asText(field.name ?? fieldConfig.name), ord: Number(field.ord ?? index) };
          }),
          templates: own(templates).map(templateOf),
          css: asText(config.css),
          tags: [],
        };
      });
    return models
      .map((model) => ({ ...model, unsupported: modelIsUnsupported(model) }))
      .sort((a, b) => a.id - b.id);
  }
  return Object.entries(parseJson(col?.models, {}))
    .map(([key, model]) => {
      const fields = Array.isArray(model?.flds) ? model.flds : [];
      const templates = Array.isArray(model?.tmpls) ? model.tmpls : [];
      return {
        id: Number(model?.id ?? key),
        name: asText(model?.name),
        kind: Number(model?.type ?? 0) === 1 ? 'cloze' : 'normal',
        fields: fields
          .map((field, index) => ({ name: asText(field.name), ord: Number(field.ord ?? index) }))
          .sort((a, b) => a.ord - b.ord),
        templates: templates.map(templateOf),
        css: asText(model?.css),
        tags: Array.isArray(model?.tags) ? model.tags.map(asText) : [],
      };
    })
    .map((model) => ({ ...model, unsupported: modelIsUnsupported(model) }))
    .sort((a, b) => a.id - b.id);
}

function readNotes(db) {
  return rows(db, 'SELECT id, guid, mid, mod, tags, flds FROM notes').map((note) => ({
    id: Number(note.id),
    guid: asText(note.guid),
    mid: Number(note.mid),
    mod: Number(note.mod),
    tags: tagList(note.tags),
    fields: asText(note.flds).split('\u001f'),
  }));
}

function readCards(db) {
  const hasData = columnNames(db, 'cards').includes('data');
  const sql = `SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, odue${hasData ? ', data' : ''} FROM cards`;
  return rows(db, sql).map((card) => ({
    id: Number(card.id),
    nid: Number(card.nid),
    did: Number(card.did),
    ord: Number(card.ord),
    type: Number(card.type),
    queue: Number(card.queue),
    due: Number(card.due),
    ivl: Number(card.ivl),
    factor: Number(card.factor),
    reps: Number(card.reps),
    lapses: Number(card.lapses),
    left: Number(card.left),
    odue: Number(card.odue),
    data: asText(card.data),
  }));
}

function readRevlog(db) {
  return rows(db, 'SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM revlog').map((row) => ({
    id: Number(row.id),
    cid: Number(row.cid),
    ease: Number(row.ease),
    ivl: Number(row.ivl),
    lastIvl: Number(row.lastIvl),
    factor: Number(row.factor),
    time: Number(row.time),
    type: Number(row.type),
  }));
}

/**
 * Anki card -> the scheduling terms src/srs.js uses.
 *
 *   new (type 0)         -> learning, no `due` (the importer chooses when)
 *   learning (type 1/3)  -> learning, `due` from Anki's timestamp (minutes)
 *   review (type 2)      -> interval in days, ease = factor/1000 (min 1.3)
 *   queue -1/-2/-3       -> suspended (imported but out of the queue)
 *   FSRS `data` with s/d is kept as `fsrs`, not used by SM-2.
 */
export function sm2FromCard(card, { crt = 0 } = {}) {
  const type = Number(card?.type ?? 0);
  const queue = Number(card?.queue ?? 0);
  const factor = Number(card?.factor ?? 0);
  const ease = factor > 0 ? Math.max(MIN_EASE, factor / 1000) : DEFAULT_EASE;
  const suspended = queue <= -1 && queue >= -3;
  const state = {
    learning: type !== 2,
    interval: 0,
    ease,
    reps: Number(card?.reps ?? 0),
    lapses: Number(card?.lapses ?? 0),
    due: null,
    suspended,
    fsrs: null,
  };

  const data = parseJson(card?.data, null);
  let chino = null;
  if (data && typeof data === 'object') {
    const memory = data.fsrs && typeof data.fsrs === 'object' ? data.fsrs : data;
    const stability = Number(memory.s ?? memory.stability ?? NaN);
    const difficulty = Number(memory.d ?? memory.difficulty ?? NaN);
    if (Number.isFinite(stability) && Number.isFinite(difficulty)) state.fsrs = { s: stability, d: difficulty };
    if (data.chino && typeof data.chino === 'object') chino = data.chino;
  }

  if (type === 2) {
    const day = Number(card?.odue ?? 0) > 0 ? Number(card.odue) : Number(card?.due ?? 0);
    state.interval = Math.max(0, Number(card?.ivl ?? 0));
    state.due = msOfDay(day, Number(crt) * 1000, ROLLOVER_HOUR);
  } else if (type === 1 || type === 3) {
    const due = Number(card?.due ?? 0);
    // Learning cards store `due` as a Unix timestamp in seconds; new cards
    // store their position in the queue (small integer) instead.
    if (due > 1_000_000_000) state.due = due * 1000;
    state.interval = Math.max(0, Number(card?.ivl ?? 0)) / 1440;
  }
  state.chino = chino;
  return state;
}

function readCol(db, tables) {
  if (!tables.includes('col')) return null;
  const columns = columnNames(db, 'col');
  const wanted = ['crt', 'conf', 'decks', 'dconf', 'models'].filter((name) => columns.includes(name));
  if (!wanted.includes('crt')) return null;
  const row = rows(db, `SELECT ${wanted.join(', ')} FROM col`)[0];
  if (!row) return null;
  return {
    crt: Number(row.crt ?? 0),
    conf: parseJson(row.conf, {}),
    decks: row.decks,
    models: row.models,
  };
}

async function readMediaMap(archive, format, bytesForEntry) {
  const media = {};
  if (!archive.has('media')) return media;
  const zstd = format === 'anki21b';
  const list = await archive.read('media');
  let entries;
  if (zstd) {
    const { decompress } = await loadZstd();
    entries = decodeMediaEntries(decompress(list));
  } else {
    const map = parseJson(new TextDecoder('utf-8').decode(list), {});
    entries = Object.entries(map).map(([index, name]) => ({ name: asText(name), size: 0, legacyIndex: Number(index) }));
  }
  for (const [index, entry] of entries.entries()) {
    if (!entry.name) continue;
    const entryName = String(entry.legacyIndex ?? index);
    if (!archive.has(entryName)) continue;
    const zipEntry = archive.entry?.(entryName);
    media[entry.name] = {
      entry: entryName,
      size: Number(entry.size ?? 0) || Number(zipEntry?.size ?? 0),
      mime: mediaMime(entry.name),
      compressed: zstd,
      sha1: entry.sha1 ? Array.from(entry.sha1, (byte) => byte.toString(16).padStart(2, '0')).join('') : null,
    };
    if (bytesForEntry) media[entry.name].bytes = await bytesForEntry(entryName);
  }
  return media;
}

/**
 * Read one package. `input` is a Uint8Array, Blob or File.
 * Returns `{ok:true, ...}` or `{ok:false, error:{code,message}}` — never throws
 * for bad input.
 */
export async function readAnkiPackage(input, {
  maxBytes, base, mediaBytes = false, isCancelled, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
} = {}) {
  const cancelled = () => (typeof isCancelled === 'function' ? Boolean(isCancelled()) : false);
  if (cancelled()) return failure('cancelled', 'the read was cancelled');
  let archive;
  try {
    archive = await openZip(input, { maxBytes, maxOutputBytes });
  } catch (error) {
    if (error instanceof ZipError) return failure(error.code, error.message);
    return failure('not-a-zip', error.message ?? String(error));
  }
  if (cancelled()) return failure('cancelled', 'the read was cancelled');

  // 1. Version: the newest collection entry wins.
  let collection = null;
  if (archive.has('meta')) {
    try {
      // `meta` is a plain protobuf message (not zstd); only the collection and
      // the media list are compressed in latest packages.
      const meta = decodeMeta(await archive.read('meta'));
      if (meta.version === 3) collection = COLLECTIONS[0];
      else if (meta.version === 2) collection = COLLECTIONS[1];
      else if (meta.version === 1) collection = COLLECTIONS[2];
      else return failure('unsupported-version', `unknown package meta version ${meta.version}`);
    } catch (error) {
      if (error instanceof PbError || error?.code === 'bad-protobuf') return failure('bad-protobuf', error.message);
      return failure('zstd-failed', `could not read "meta": ${error.message ?? error}`);
    }
  }
  if (!collection) collection = COLLECTIONS.find((candidate) => archive.has(candidate.entry)) ?? null;
  if (!collection || !archive.has(collection.entry)) {
    return failure('no-collection', 'archive has no collection.anki2, collection.anki21 or collection.anki21b');
  }

  // 2. Bytes of the SQLite database (latest packages store it zstd-compressed).
  let database;
  try {
    database = await archive.read(collection.entry);
    if (collection.format === 'anki21b') {
      const { decompress } = await loadZstd({ base });
      database = decompress(database);
    }
    // zstd output is not in the zip directory: budget it by real bytes.
    if (database.length > maxOutputBytes) {
      return failure('too-large', `the collection expands to ${database.length} bytes (limit ${maxOutputBytes})`);
    }
  } catch (error) {
    if (error instanceof ZipError) return failure(error.code, error.message);
    return failure('zstd-failed', `could not read "${collection.entry}": ${error.message ?? error}`);
  }

  // 3. Open with SQLite.
  let db;
  try {
    const SQL = await loadSqlite({ base });
    db = new SQL.Database(database);
    const tables = tableNames(db);
    if (!tables.includes('col') || !tables.includes('notes') || !tables.includes('cards')) {
      return failure('empty-db', 'the SQLite database has no Anki tables');
    }
    const col = readCol(db, tables);
    if (!col) {
      return failure('empty-db', 'the Anki collection row is empty');
    }
    const decks = readDecks(db, tables, col);
    const models = readModels(db, tables, col);
    const notes = readNotes(db);
    const cards = readCards(db);
    const revlog = tables.includes('revlog') ? readRevlog(db) : [];

    // Media is read one file at a time; the running total keeps a package
    // whose files balloon after decompression from filling the memory.
    let mediaOutput = 0;
    const readMediaBytes = async (entryName) => {
      const raw = await archive.read(entryName);
      let out = raw;
      if (collection.format === 'anki21b') {
        const { decompress } = await loadZstd({ base });
        out = decompress(raw);
      }
      mediaOutput += out.length;
      if (out.length > maxOutputBytes || mediaOutput > maxOutputBytes) {
        throw new ZipError('too-large', `media expands past the ${maxOutputBytes}-byte limit`);
      }
      return out;
    };
    const media = await readMediaMap(archive, collection.format, mediaBytes ? readMediaBytes : null);
    /** Starts a new read pass, so a retry after a failed import is not refused. */
    const resetBudget = () => {
      mediaOutput = 0;
      archive.resetBudget?.();
    };
    /** Bytes of one media file, by its original file name. */
    const readMedia = async (name) => {
      if (cancelled()) {
        const error = new Error('the read was cancelled');
        error.code = 'cancelled';
        throw error;
      }
      const info = media[name];
      if (!info) throw new Error(`anki: media "${name}" is not in the package`);
      return readMediaBytes(info.entry);
    };

    return {
      ok: true,
      format: collection.format,
      schemaVersion: collection.schemaVersion,
      tables,
      crt: col.crt,
      crtMs: col.crt * 1000,
      conf: col.conf,
      decks,
      models,
      notes,
      cards,
      revlog,
      media,
      readMedia,
      resetBudget,
      stats: {
        decks: decks.length,
        models: models.length,
        notes: notes.length,
        cards: cards.length,
        revlog: revlog.length,
        media: Object.keys(media).length,
      },
    };
  } catch (error) {
    return failure('sqlite-failed', `could not open the Anki database: ${error.message ?? error}`);
  } finally {
    try {
      db?.close?.();
    } catch {
      /* already closed */
    }
  }
}
