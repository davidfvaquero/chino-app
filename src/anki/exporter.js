/**
 * exporter.js — export the app's cards (own word cards and imported Anki
 * collections) back to a legacy Anki package (.apkg: `collection.anki2` +
 * `media` JSON map) that Anki 2.1 / AnkiDroid import without losing progress.
 *
 * What is preserved:
 *   - imported Anki notes keep their original `guid`, note type id (`mid`),
 *     fields, tags and model (fields + templates + CSS) straight from the
 *     collection record stored in src/anki/media-store.js;
 *   - the app's own cards get a synthetic note type ("Chino app", mid
 *     9900000001) and a stable guid derived from the card id, so exporting
 *     twice does not duplicate notes when imported back in Anki;
 *   - scheduling: interval (days), ease (factor * 1000), reps, lapses,
 *     due in days from `col.crt`, learning timestamps, suspended (queue -1);
 *   - history: imported revlog rows plus one synthetic row per reviewed app
 *     card (from `lastReviewed`), so Anki shows a review history. Revlog ids
 *     are epoch milliseconds (Anki's own unit); reviews made in the same
 *     millisecond get the smallest +1 ms shift that keeps the id unique;
 *   - media: audio/images read from the local media store (never synced).
 *
 * Pure logic: no DOM. Persistence only through the storage API (cards) and a
 * media store instance (blobs). SQLite is the vendored sql.js.
 *
 * Exports:
 *   exportPackage({ store, media, cards, now, deckName }) -> Promise<{ bytes, stats, filename }>
 *   exportFilename(ts?) -> 'chino-anki-YYYY-MM-DD.apkg'
 */
import storage from '../storage.js';
import { loadSqlite } from './sqlite.js';
import { buildZip } from './zip-write.js';
import { createMediaStore } from './media-store.js';
import { isNewCard } from '../srs.js';
import { localDayKey } from '../day.js';
import { dayOf, msOfDay, ROLLOVER_HOUR, revlogIdFor, revlogTimeOf } from './package.js';

export const DAY_S = 86_400;
export const SYNTH_MODEL_ID = 9900000001;
const SYNTH_MODEL = {
  id: SYNTH_MODEL_ID,
  name: 'Chino app',
  kind: 'normal',
  fields: [
    { name: 'Hanzi', ord: 0 },
    { name: 'Pinyin', ord: 1 },
    { name: 'Meaning', ord: 2 },
    { name: 'Example', ord: 3 },
    { name: 'Tags', ord: 4 },
    { name: 'MeaningEs', ord: 5 },
  ],
  templates: [
    {
      name: 'Card 1',
      ord: 0,
      qfmt: '<div class="hanzi">{{Hanzi}}</div>',
      afmt: '{{FrontSide}}<hr id="answer"><div>{{Pinyin}}</div><div>{{Meaning}}</div>'
        + '<div>{{Example}}</div>{{#MeaningEs}}<div class="meaning-es">{{MeaningEs}}</div>{{/MeaningEs}}',
    },
  ],
  css: '.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; } .hanzi { font-size: 40px; }',
  tags: [],
};

/** Deterministic 31-bit positive integer from a string (Anki ids are ints). */
export function hashId(text, salt = 0) {
  let hash = (2166136261 ^ salt) >>> 0;
  const value = String(text ?? '');
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  // Keep it in the positive 31-bit range and away from 0/1 (reserved decks).
  return ((hash % 2_000_000_000) + 2) >>> 0;
}

/** Deterministic Anki guid (10 chars, base36) for app-native cards. */
export function guidFor(id) {
  const a = hashId(id, 1).toString(36);
  const b = hashId(String(id), 7).toString(36);
  return `${a}${b}`.slice(0, 10).padEnd(10, '0');
}

export function exportFilename(ts = Date.now()) {
  return `chino-anki-${localDayKey(new Date(ts))}.apkg`;
}

const asString = (value) => (value === null || value === undefined ? '' : String(value));

/** One model in Anki schema 11 JSON shape. */
function modelJson(model) {
  const id = Number(model.id);
  const fields = (model.fields ?? []).map((field, index) => ({
    name: asString(field?.name ?? field), ord: Number(field?.ord ?? index),
    font: 'Arial', size: 20, sticky: false,
  }));
  const templates = (model.templates ?? []).map((template, index) => ({
    name: asString(template?.name ?? `Card ${index + 1}`), ord: Number(template?.ord ?? index),
    qfmt: asString(template?.qfmt), afmt: asString(template?.afmt),
    did: null, bqfmt: '', bafmt: '', bfont: '', bsize: 0,
  }));
  return {
    id,
    name: asString(model.name ?? `Model ${id}`),
    type: model.kind === 'cloze' ? 1 : 0,
    mod: 0, usn: -1, sortf: 0, did: null,
    tmpls: templates.length ? templates : modelJson(SYNTH_MODEL).tmpls,
    flds: fields.length ? fields : modelJson(SYNTH_MODEL).flds,
    css: asString(model.css ?? ''),
    tags: Array.isArray(model.tags) ? model.tags : [],
    vers: [],
  };
}

function deckJson(id, name) {
  return {
    id, name, mod: 0, usn: -1, desc: '', dyn: 0, conf: 1, collapsed: false, browserCollapsed: false,
    timeToday: [0, 0], newToday: [0, 0], revToday: [0, 0], lrnToday: [0, 0], extendNew: 0, extendRev: 0,
  };
}

const RATING_EASE = { again: 1, hard: 2, good: 3, easy: 4 };

/**
 * Card record -> Anki card row values (schema 11).
 * `order` is the position among new cards (Anki's `due` for new cards).
 */
export function ankiCardRow(card, { crt, crtMs, cardId, noteId, deckId, order = 0, now = Date.now() }) {
  const suspended = Boolean(card.suspended);
  const newCard = isNewCard(card) || ((card.reps ?? 0) === 0 && !card.lastReviewed && !(card.interval > 0));
  const ease = Math.max(1.3, Number(card.ease ?? 2.5));
  const factor = Math.round(ease * 1000);
  const reviews = Number(card.reviews ?? card.reps ?? 0);
  const reps = Number(card.reps ?? card.reviews ?? 0);
  const dueMs = Number(card.due ?? now);
  let type = 0;
  let queue = 0;
  let due = order;
  let ivl = 0;
  let left = 0;
  if (newCard) {
    type = 0;
    queue = 0;
    due = order;
  } else if (card.learning) {
    type = 1;
    queue = 1;
    due = Math.round(dueMs / 1000);
    ivl = Math.max(0, Math.round(Number(card.interval ?? 0) * 1440));
    left = 1;
  } else {
    type = 2;
    queue = 2;
    ivl = Math.max(1, Math.round(Number(card.interval ?? 1)));
    due = dayOf(dueMs, Number.isFinite(Number(crtMs)) ? Number(crtMs) : Number(crt ?? 0) * 1000, ROLLOVER_HOUR);
  }
  if (suspended) queue = -1;
  const mod = Math.max(1, Math.floor(Number(card.lastReviewed ?? card.addedAt ?? now) / 1000));
  return {
    id: cardId, nid: noteId, did: deckId, ord: Number(card.anki?.clozeOrd ? card.anki.clozeOrd - 1 : (card.anki?.ord ?? 0)),
    mod, usn: -1, type, queue, due, ivl, factor,
    reps: reviews, lapses: Number(card.lapses ?? 0),
    left, odue: 0, odid: 0, flags: 0,
    data: JSON.stringify({ chino: { reviews, reps, interval: Number(card.interval ?? 0) } }),
  };
}

/** Groups the cards into notes, keeping imported notes intact. */
function collectNotes(cards, collections, { crt, crtMs, now }) {
  const notes = new Map(); // guid -> { id, guid, mid, mod, tags, fields }
  const extras = []; // synthetic notes for cards without a stored note
  const models = new Map(); // id -> model
  const cardRows = [];
  const cardToNumeric = new Map();
  // Card and note ids must be unique inside one package: two imported
  // collections can share the numeric Anki ids they came with.
  const usedCardIds = new Set();
  const usedNoteIds = new Set();
  // Two collections may use the SAME numeric `mid` for different note types.
  // The output model ids are chosen per (collection, mid) pair; only models
  // with identical fields and templates share one output id.
  const modelOut = new Map(); // `${collectionId}:${mid}` -> output mid
  const modelSig = new Map(); // output mid -> signature
  const signatureOf = (model) => JSON.stringify({ kind: model?.kind ?? 'normal', fields: model?.fields ?? [], templates: model?.templates ?? [], css: model?.css ?? '' });
  const outputModelId = (collectionId, mid, model) => {
    const key = `${collectionId}:${mid}`;
    if (modelOut.has(key)) return modelOut.get(key);
    const signature = signatureOf(model);
    let out = mid;
    if (modelSig.has(out) && modelSig.get(out) !== signature) {
      out = hashId(`model:${collectionId}:${mid}`, 13);
      while (modelSig.has(out) && modelSig.get(out) !== signature) out = nextFreeId(out);
    }
    modelSig.set(out, signature);
    modelOut.set(key, out);
    if (!models.has(out)) models.set(out, modelJson({ ...model, id: out }));
    return out;
  };
  const nextFreeId = (id) => (id >= 2_000_000_000 ? 2 : id + 1);
  const uniqueCardId = (candidate, card) => {
    let id = Number.isFinite(candidate) && candidate > 0 ? candidate : hashId(`card:${card.id}`, 11);
    while (usedCardIds.has(id)) id = nextFreeId(id);
    usedCardIds.add(id);
    return id;
  };
  const uniqueNoteId = (guid) => {
    let id = hashId(`note:${guid}`, 3);
    while (usedNoteIds.has(id)) id = nextFreeId(id);
    usedNoteIds.add(id);
    return id;
  };
  const ordered = [...cards].sort(
    (a, b) => Number(a.due ?? 0) - Number(b.due ?? 0) || String(a.id).localeCompare(String(b.id)),
  );
  let newOrder = 0;

  for (const card of ordered) {
    const collectionId = card.anki?.collectionId;
    const collection = collectionId ? collections.get(collectionId) : null;
    let guid;
    let mid;
    let noteFields;
    let noteId;
    let deckId;
    let deckName = card.deckName || collection?.name || 'Chino app';

    if (collection && card.anki?.noteGuid) {
      guid = card.anki.noteGuid;
      const note = (collection.notes ?? []).find((entry) => entry.guid === guid);
      const sourceMid = Number(note?.mid ?? card.anki.modelId ?? SYNTH_MODEL_ID);
      const model = collection.models?.[sourceMid] ?? Object.values(collection.models ?? {}).find((m) => Number(m.id) === sourceMid);
      mid = model ? outputModelId(collectionId, sourceMid, model) : sourceMid;
      if (note) {
        noteFields = note.fields;
      } else {
        noteFields = [asString(card.hanzi || card.ankiFront), asString(card.pinyin), asString((card.english ?? []).join('; '))];
      }
      if (!notes.has(guid)) {
        notes.set(guid, {
          id: uniqueNoteId(guid), guid, mid, mod: Number(note?.mod ?? card.anki?.noteMod ?? 1),
          tags: Array.isArray(note?.tags) ? note.tags.join(' ') : '', fields: noteFields,
        });
      }
      noteId = notes.get(guid).id;
      deckId = hashId(`deck:${collectionId}:${deckName}`, 5);
    } else {
      guid = guidFor(card.id);
      mid = SYNTH_MODEL_ID;
      if (!models.has(mid)) models.set(mid, modelJson(SYNTH_MODEL));
      const title = card.deckName || deckName;
      deckName = title === 'Chino app' ? 'Chino app' : title;
      noteFields = [
        asString(card.hanzi ?? card.simp ?? card.ankiFront ?? ''),
        asString(card.pinyin ?? ''),
        asString((card.english ?? card.defs ?? []).join('; ')),
        asString(card.example ?? card.ankiBack ?? ''),
        [card.kind, card.source].filter(Boolean).join(' '),
        // Spanish translation, shown on the exported back and read back on import.
        asString((card.meaningEs ?? []).join('; ')),
      ];
      deckId = hashId(`deck:own:${deckName}`, 5);
      if (!notes.has(guid)) {
        notes.set(guid, { id: uniqueNoteId(guid), guid, mid, mod: Math.floor(Number(now) / 1000), tags: card.source ? `source:${card.source}` : '', fields: noteFields });
      }
      noteId = notes.get(guid).id;
    }

    const order = isNewCard(card) || !(card.reps > 0) ? newOrder++ : 0;
    // Imported cards keep their numeric id while it is free; when two
    // collections collide, a deterministic id derived from the app card id
    // (which already carries the collection) takes over.
    const numericId = uniqueCardId(Number(card.anki?.cardId), card);
    const row = ankiCardRow(card, { crt, crtMs, cardId: numericId, noteId, deckId, order, now });
    const rowWithMeta = { ...row, __cardId: card.id, __collectionId: collectionId ?? null, __deckName: deckName };
    cardRows.push(rowWithMeta);
    cardToNumeric.set(card.id, numericId);
    extras.push({ card, numericId, noteId });
  }
  return { notes, models, cardRows, cardToNumeric };
}

/** Builds the SQLite database bytes + media map for the legacy .apkg. */
async function buildDatabase(cards, collections, now) {
  const crtMs = msOfDay(0, Number(now), ROLLOVER_HOUR);
  const crt = Math.floor(crtMs / 1000);
  const SQL = await loadSqlite();
  const db = new SQL.Database();
  db.run(`CREATE TABLE col (id integer PRIMARY KEY, crt integer, mod integer, scm integer, ver integer,
    dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text)`);
  db.run(`CREATE TABLE notes (id integer PRIMARY KEY, guid text, mid integer, mod integer, usn integer,
    tags text, flds text, sfld integer, csum integer, flags integer, data text)`);
  db.run(`CREATE TABLE cards (id integer PRIMARY KEY, nid integer, did integer, ord integer, mod integer,
    usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer,
    lapses integer, left integer, odue integer, odid integer, flags integer, data text)`);
  db.run(`CREATE TABLE revlog (id integer PRIMARY KEY, cid integer, usn integer, ease integer, ivl integer,
    lastIvl integer, factor integer, time integer, type integer)`);
  db.run('CREATE TABLE graves (usn integer, oid integer, type integer)');

  const { notes, models, cardRows, cardToNumeric } = collectNotes(cards, collections, { crt, crtMs, now });

  const decks = new Map();
  const deckIdOwn = hashId('deck:own:Chino app', 5);
  decks.set(deckIdOwn, deckJson(deckIdOwn, 'Chino app'));
  for (const row of cardRows) {
    if (!decks.has(row.did)) decks.set(row.did, deckJson(row.did, row.__deckName || 'Chino app'));
  }
  const modelObj = Object.fromEntries([...models].map(([id, model]) => [String(id), model]));
  const deckObj = Object.fromEntries([...decks].map(([id, deck]) => [String(id), deck]));
  const conf = { schedVer: 2, activeDecks: [deckIdOwn], curDeck: deckIdOwn, newSpread: 0, dueCounts: true };
  db.run(
    'INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, -1, 0, ?, ?, ?, ?, ?)',
    [crt, Math.floor(now / 1000), Math.floor(now / 1000), JSON.stringify(conf), JSON.stringify(modelObj), JSON.stringify(deckObj), '{}', '{}'],
  );

  for (const note of notes.values()) {
    const joined = note.fields.map(asString).join('\u001f');
    db.run('INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, \'\')', [
      note.id, note.guid, note.mid, note.mod, note.tags, joined, asString(note.fields[0]), hashId(joined, 17),
    ]);
  }
  for (const row of cardRows) {
    db.run('INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      row.id, row.nid, row.did, row.ord, row.mod, row.usn, row.type, row.queue, row.due, row.ivl,
      row.factor, row.reps, row.lapses, row.left, row.odue, row.odid, row.flags, row.data,
    ]);
  }

  // History: imported revlog rows + synthetic rows for app reviews (last and,
  // when different, first review), so lastReviewed/firstReviewedAt round-trip.
  const revlog = [];
  const seenIds = new Set();
  const collectionIds = new Set(cardRows.map((row) => row.__collectionId).filter(Boolean));
  const revlogRange = new Map(); // numeric card id -> { min, max } (epoch ms)
  const trackRange = (cid, at) => {
    const range = revlogRange.get(cid) ?? { min: Infinity, max: -Infinity };
    if (at < range.min) range.min = at;
    if (at > range.max) range.max = at;
    revlogRange.set(cid, range);
  };
  // `revlog.id` is epoch ms (Anki's own unit). Ties inside one millisecond get
  // the smallest free +1 ms shift, so the id stays unique and keeps its
  // standard meaning; nothing here re-scales the timestamp.
  const revlogId = (ms) => {
    let id = revlogIdFor(ms, 0);
    for (let shift = 1; seenIds.has(id) && shift < 1000; shift += 1) id = revlogIdFor(ms, shift);
    while (seenIds.has(id)) id += 1;
    seenIds.add(id);
    return id;
  };
  const addRevlog = (cid, atMs, { ease = 3, ivl = 0, lastIvl = 0, factor = 2500, time = 0, type = 0 } = {}) => {
    const ms = Math.round(Number(atMs));
    if (!Number.isFinite(ms) || ms <= 0) return;
    revlog.push({ id: revlogId(ms), cid, ease, ivl, lastIvl, factor, time, type });
    trackRange(cid, ms);
  };
  // Imported notes keep their original Anki card id so revlog rows find them.
  const ankiCardToAppId = new Map();
  for (const card of cards) {
    if (card.anki?.cardId != null && card.anki?.collectionId) ankiCardToAppId.set(`${card.anki.collectionId}:${card.anki.cardId}`, card.id);
  }
  for (const collectionId of collectionIds) {
    const record = collections.get(collectionId);
    for (const entry of record?.revlog ?? []) {
      const appId = ankiCardToAppId.get(`${collectionId}:${entry.cid}`);
      const numeric = appId ? cardToNumeric.get(appId) : null;
      if (!numeric) continue;
      addRevlog(numeric, revlogTimeOf(entry.id), {
        ease: Number(entry.ease ?? 3), ivl: Number(entry.ivl ?? 0), lastIvl: Number(entry.lastIvl ?? 0),
        factor: Number(entry.factor ?? 2500), time: Number(entry.time ?? 0), type: Number(entry.type ?? 0),
      });
    }
  }
  for (const row of cardRows) {
    const card = cards.find((entry) => entry.id === row.__cardId);
    const last = Number(card?.lastReviewed ?? 0);
    const first = Number(card?.firstReviewedAt ?? 0);
    const range = revlogRange.get(row.id) ?? { min: Infinity, max: -Infinity };
    const factor = Math.round(Math.max(1.3, Number(card?.ease ?? 2.5)) * 1000);
    if (last && last > range.max) {
      addRevlog(row.id, last, {
        ease: RATING_EASE[card?.lastRating] ?? 3,
        ivl: Math.max(0, Math.round(Number(card?.interval ?? 0))),
        lastIvl: Math.max(0, Math.round(Number(card?.interval ?? 0) / 2)),
        factor,
        type: card?.learning ? 0 : 1,
      });
    }
    if (first && first < range.min && first !== last) {
      addRevlog(row.id, first, { ease: 3, ivl: 0, lastIvl: 0, factor, type: 0 });
    }
  }
  for (const entry of revlog) {
    if (!entry.cid) continue;
    db.run('INSERT OR IGNORE INTO revlog VALUES (?, ?, -1, ?, ?, ?, ?, ?, ?)', [
      Number(entry.id), Number(entry.cid), Number(entry.ease ?? 3), Number(entry.ivl ?? 0),
      Number(entry.lastIvl ?? 0), Number(entry.factor ?? 2500), Number(entry.time ?? 0), Number(entry.type ?? 0),
    ]);
  }

  const bytes = new Uint8Array(db.export());
  db.close();
  return { bytes, crt, notes: notes.size, cards: cardRows.length, revlog: revlog.length };
}

/**
 * Builds a complete .apkg from the app's stored cards (own + collections).
 * `cards` defaults to every card in the `srs` store; `media` defaults to the
 * shared local media store.
 */
export async function exportPackage({ store = storage, media = createMediaStore(), cards, now = Date.now(), deckName } = {}) {
  const list = cards ?? (await store.list('srs')).map((row) => row.value).filter(Boolean);
  const collections = new Map((await media.listCollections?.() ?? []).map((record) => [record.id, record]));
  const { bytes: dbBytes, notes, cards: cardCount, revlog } = await buildDatabase(list, collections, now);

  // Media files used by the exported cards, read from the local store only.
  const mediaEntries = [];
  const mediaMap = {};
  let mediaBytes = 0;
  const wanted = new Set();
  for (const card of list) {
    const collectionId = card.anki?.collectionId;
    if (!collectionId) continue;
    for (const name of [...(card.media ?? []), ...(card.ankiSounds?.front ?? []), ...(card.ankiSounds?.back ?? [])]) {
      if (name) wanted.add(`${collectionId}\u0000${name}`);
    }
  }
  for (const key of wanted) {
    const [collectionId, name] = key.split('\u0000');
    const blob = await media.getBlob?.(collectionId, name);
    if (!blob) continue;
    const data = new Uint8Array(await blob.arrayBuffer());
    mediaMap[String(mediaEntries.length)] = name;
    mediaEntries.push({ name: String(mediaEntries.length), data });
    mediaBytes += data.length;
  }

  const files = [
    { name: 'collection.anki2', data: dbBytes },
    { name: 'media', data: new TextEncoder().encode(JSON.stringify(mediaMap)) },
    ...mediaEntries,
  ];
  const bytes = buildZip(files);
  return {
    bytes,
    filename: exportFilename(now),
    stats: { notes, cards: cardCount, revlog, media: mediaEntries.length, mediaBytes, bytes: bytes.length },
  };
}
