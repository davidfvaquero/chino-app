/**
 * importer.js — collections of Anki packages: preview, selective import,
 * re-import merge, undo, list and revlog -> stats.
 *
 * Builds on src/anki/package.js (reading), src/anki/import-deck.js (turning
 * notes into review cards) and src/anki/media-store.js (local media and
 * collection records). Cards live in the app's syncable `srs` store; media
 * stays in the local `chino-anki` database.
 *
 * Re-import rule: a card already in the deck (same collection + note guid +
 * template) is updated only when its note is newer (`mod`); the schedule of
 * the most recent side wins, comparing `lastReviewed` against the package's
 * last review (revlog) / note modification time. Cards studied in the app
 * after the package was exported keep their progress.
 *
 * Exports:
 *   deckTree(decks)
 *   detectMapping(model)
 *   packageWarnings(result)
 *   usesFsrs(result)
 *   previewPackage(result, { store, media, targetCollectionId, name })
 *   importCollection(result, options) -> summary
 *   undoCollection(collectionId, { store, media }) -> summary
 *   listCollections({ store, media }) -> [{ id, name, importedAt, cards, mediaBytes, counts }]
 *   importRevlog(revlog, { store, collectionId, seen }) -> { seen, statsAdded, added }
 *   revertRevlog({ store, statsAdded, days })
 */
import storage from '../storage.js';
import { createMediaStore } from './media-store.js';
import { buildImport, collectionIdFor } from './import-deck.js';
import { mediaMime, revlogTimeOf } from './package.js';
import { localDayKey, localDayNumber } from '../day.js';

export const ADDON_TABLES = new Set([
  'col', 'notes', 'cards', 'revlog', 'graves', 'decks', 'notetypes', 'fields', 'templates',
  'deck_config', 'config', 'tags', 'sqlite_sequence', 'media', 'meta',
]);

const FIELD_PATTERNS = {
  hanzi: /^(simplified|hanzi|chinese|character|word|front)$|simplified|hanzi|chinese/i,
  traditional: /traditional/i,
  pinyin: /pinyin|pronunciation/i,
  meaning: /^(meaning|definition|english|translation|spanish|significado|gloss)$|meaning|definition|translation|significado/i,
  example: /^(sentence|example)/i,
  audio: /audio/i,
  image: /image|picture/i,
};

/** Suggested field mapping for a note type (null field when nothing fits). */
export function detectMapping(model) {
  const fields = (model?.fields ?? model?.flds ?? []).map((field) => (typeof field === 'string' ? field : field.name)).filter(Boolean);
  const used = new Set();
  const pick = (pattern, preferExact) => {
    const exact = preferExact ? fields.find((name) => new RegExp(`^(${preferExact})$`, 'i').test(name)) : null;
    if (exact && !used.has(exact)) return exact;
    const found = fields.find((name) => !used.has(name) && pattern.test(name));
    return found ?? null;
  };
  const mapping = {
    hanzi: pick(FIELD_PATTERNS.hanzi, 'Simplified|Hanzi|Chinese|Word|Front'),
    traditional: pick(FIELD_PATTERNS.traditional),
    pinyin: pick(FIELD_PATTERNS.pinyin),
    meaning: pick(FIELD_PATTERNS.meaning, 'Meaning|Definition|English|Translation|Spanish'),
    example: pick(FIELD_PATTERNS.example, 'Sentence|Example'),
    audio: pick(FIELD_PATTERNS.audio),
    image: pick(FIELD_PATTERNS.image),
  };
  for (const key of Object.keys(mapping)) if (mapping[key]) used.add(mapping[key]);
  return mapping;
}

/** Flat deck list -> nested tree with per-deck card counts. */
export function deckTree(decks, cards = []) {
  const byName = new Map();
  const roots = [];
  const nodes = new Map();
  for (const deck of decks ?? []) {
    const path = Array.isArray(deck.path) && deck.path.length ? deck.path : String(deck.name ?? '').split('::').filter(Boolean);
    const key = path.join('::');
    if (!nodes.has(key)) {
      const node = { id: deck.id, name: path.at(-1) ?? deck.name, fullName: key, path, children: [], cards: 0, existing: 0, states: { new: 0, learning: 0, review: 0, suspended: 0 } };
      nodes.set(key, node);
      const parent = path.length > 1 ? nodes.get(path.slice(0, -1).join('::')) : null;
      if (parent) parent.children.push(node);
      else roots.push(node);
    } else {
      nodes.get(key).id = deck.id;
    }
    byName.set(deck.id, nodes.get(key));
  }
  for (const card of cards ?? []) {
    const node = byName.get(Number(card.anki?.deckId)) ?? null;
    if (!node) continue;
    node.cards += 1;
    const state = card.suspended ? 'suspended' : !card.reps ? 'new' : card.learning ? 'learning' : 'review';
    node.states[state] += 1;
    if (card.__existing) node.existing += 1;
  }
  // Parents include their children's totals in the preview.
  const roll = (node) => {
    for (const child of node.children) {
      roll(child);
      node.cards += child.cards;
      node.existing += child.existing;
      for (const key of Object.keys(node.states)) node.states[key] += child.states[key];
    }
    return node;
  };
  roots.forEach(roll);
  return roots;
}

/** True when any card carries FSRS memory state (data.fsrs). */
export function usesFsrs(result) {
  for (const card of result?.cards ?? []) {
    if (!card.data) continue;
    try {
      const data = JSON.parse(card.data);
      if (data?.fsrs || data?.s || data?.stability) return true;
    } catch {
      /* not JSON: not FSRS */
    }
  }
  return result?.conf?.fsrs === true;
}

/** Warnings for the preview: JS in templates, unknown tables, unused fields. */
export function packageWarnings(result) {
  const warnings = { jsTemplates: [], addons: false, unusedFields: [], unsupportedModels: [] };
  for (const model of result?.models ?? []) {
    if (model.unsupported) warnings.unsupportedModels.push(model.name);
    const templates = model.templates ?? [];
    const scripts = templates.some((template) =>
      /<script|\son[a-z]+\s*=|javascript:/i.test(`${template.qfmt ?? ''}\n${template.afmt ?? ''}`),
    );
    if (scripts) warnings.jsTemplates.push(model.name);
    const used = new Set();
    for (const template of templates) {
      for (const match of `${template.qfmt ?? ''}\n${template.afmt ?? ''}`.matchAll(/\{\{[#^/]?(?:[a-z]+:)?([^}:\s]+)/gi)) used.add(match[1].toLowerCase());
    }
    for (const field of model.fields ?? []) {
      if (!used.has(String(field.name ?? '').toLowerCase())) warnings.unusedFields.push({ model: model.name, field: field.name });
    }
  }
  const tables = result?.tables ?? [];
  if (tables.some((table) => !ADDON_TABLES.has(table))) warnings.addons = true;
  return warnings;
}

/** Counts cards by state from built cards. */
function stateCounts(cards) {
  const out = { new: 0, learning: 0, review: 0, suspended: 0, total: cards.length };
  for (const card of cards) {
    if (card.suspended) out.suspended += 1;
    else if (!card.reps) out.new += 1;
    else if (card.learning) out.learning += 1;
    else out.review += 1;
  }
  return out;
}

async function resolveTarget({ name, targetCollectionId, media: mediaStore }) {
  let collectionId = targetCollectionId ?? null;
  let previous = null;
  const records = (await mediaStore.listCollections?.()) ?? [];
  if (collectionId) previous = records.find((record) => record.id === collectionId) ?? (await mediaStore.getCollection?.(collectionId)) ?? null;
  else {
    previous = records.find((record) => record.name === name) ?? null;
    collectionId = previous?.id ?? null;
  }
  return { collectionId, previous };
}

/**
 * Everything the preview needs. Does not write anything.
 * Existing cards are counted by note guid against the target collection (or
 * the collection with the same name, which is the one an import would update).
 */
export async function previewPackage(result, { store = storage, media, targetCollectionId, name = 'Anki', now = Date.now() } = {}) {
  if (!result?.ok) throw new Error(`anki: cannot preview a package that failed to read (${result?.error?.code ?? 'unknown'})`);
  const mediaStore = media ?? createMediaStore();
  const target = await resolveTarget({ name, targetCollectionId, media: mediaStore });
  const collectionId = target.collectionId ?? collectionIdFor(name, now);
  const { cards } = buildImport(result, { collectionId, name, now });
  const existingRows = (await store.list('srs')).map((row) => row.value).filter(Boolean);
  const existingGuids = new Map();
  for (const card of existingRows) {
    if (card.anki?.collectionId !== collectionId || !card.anki?.noteGuid) continue;
    if (!existingGuids.has(card.anki.noteGuid)) existingGuids.set(card.anki.noteGuid, card);
  }
  const existingCardIds = new Set(existingRows.filter((card) => card.anki?.collectionId === collectionId).map((card) => card.id));
  // Mark existing for deck counts (by card id or guid when a mapped card changed template count).
  const marked = cards.map((card) => ({
    ...card,
    __existing: existingCardIds.has(card.id) || existingGuids.has(card.anki.noteGuid),
  }));
  const mediaList = Object.entries(result.media ?? {});
  const mediaBytes = mediaList.reduce((sum, [, info]) => sum + Number(info.size ?? info.bytes?.length ?? 0), 0);
  const warnings = packageWarnings(result);
  const models = (result.models ?? []).map((model) => ({
    ...model,
    mapping: detectMapping(model),
  }));
  return {
    name,
    collectionId,
    existingCollection: target.previous ?? null,
    format: result.format,
    schemaVersion: result.schemaVersion,
    notes: result.stats?.notes ?? result.notes?.length ?? 0,
    cards: marked.length,
    revlog: result.stats?.revlog ?? result.revlog?.length ?? 0,
    states: stateCounts(marked),
    existing: marked.filter((card) => card.__existing).length,
    existingGuids: existingGuids.size,
    decks: deckTree(result.decks ?? [], marked),
    models,
    warnings,
    fsrs: usesFsrs(result),
    mediaCount: mediaList.length,
    mediaBytes,
    cardsList: marked,
  };
}

const SCHEDULE_KEYS = ['reviews', 'ease', 'reps', 'lapses', 'interval', 'due', 'learning', 'suspended', 'lastReviewed', 'lastRating', 'firstReviewedAt'];

function pickSchedule(card) {
  const out = {};
  for (const key of SCHEDULE_KEYS) out[key] = card?.[key];
  return out;
}

function sameSchedule(a, b) {
  return SCHEDULE_KEYS.every((key) => (a?.[key] ?? null) === (b?.[key] ?? null));
}

/** Merges one incoming card with the stored one (see re-import rule above). */
export function mergeCard(existing, incoming, incomingReviewed) {
  if (!existing) return { card: incoming, action: 'added' };
  const existingMod = Number(existing.anki?.noteMod ?? 0);
  const incomingMod = Number(incoming.anki?.noteMod ?? 0);
  const mapChanged = JSON.stringify(existing.anki?.mapped ?? null) !== JSON.stringify(incoming.anki?.mapped ?? null);
  const contentChanged = incomingMod > existingMod || mapChanged;
  const existingLast = existing.lastReviewed == null ? 0 : Number(existing.lastReviewed);
  const incomingLast = Number(incomingReviewed ?? incoming.anki?.noteMod ?? 0);
  const existingNew = !(existing.reps > 0) && existing.lastReviewed == null && existing.firstReviewedAt == null;
  const appWins = existingNew || (existing.lastReviewed != null && existingLast > incomingLast);
  const schedule = appWins ? pickSchedule(existing) : pickSchedule(incoming);
  const base = contentChanged ? incoming : existing;
  const merged = { ...base, ...schedule, addedAt: existing.addedAt ?? incoming.addedAt };
  if (!contentChanged && sameSchedule(existing, merged)) return { card: existing, action: 'skipped' };
  return { card: merged, action: 'updated' };
}

const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Write log for all-or-nothing operations: every `set` remembers the previous
 * (exported for the failure test; the import uses it through importCollection)
 * value (or its absence) so `rollback()` can put the stores back exactly as
 * they were. Used by the import so cancelling mid-write leaves no cards, no
 * stats and no rotated media behind.
 */
function sameValue(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Stores whose values are sums (daily stats, streak days), not one card. */
const isCounter = (storeName, key) => storeName === 'gamification' || (storeName === 'progress' && String(key).startsWith('stats:'));

/**
 * Reverts one counter write by subtracting our own delta from whatever is
 * stored now, so a change another tab made on top of it survives. Scalars that
 * only our write produced (streak, last day) go back to their previous value.
 * Returns null when the key must be removed.
 */
export function revertCounter(previous, written, current) {
  if (!current) return null;
  if (written?.reviews !== undefined || previous?.reviews !== undefined) {
    const delta = Number(written?.reviews ?? 0) - Number(previous?.reviews ?? 0);
    const reviews = Math.max(0, Number(current.reviews ?? 0) - delta);
    if (!reviews && previous == null) return null;
    return { ...current, reviews };
  }
  const days = { ...(current.days ?? {}) };
  const keys = new Set([...Object.keys(written?.days ?? {}), ...Object.keys(previous?.days ?? {})]);
  for (const day of keys) {
    const delta = Number(written?.days?.[day] ?? 0) - Number(previous?.days?.[day] ?? 0);
    const value = Number(days[day] ?? 0) - delta;
    if (value > 0) days[day] = value;
    else delete days[day];
  }
  const untouchedByOthers = (field) => (current[field] === written?.[field] ? previous?.[field] : current[field]);
  if (previous == null && !Object.keys(days).length) return null;
  return { ...current, days, lastDay: untouchedByOthers('lastDay'), streak: untouchedByOthers('streak'), bestStreak: untouchedByOthers('bestStreak') };
}

export function createJournal(store) {
  const entries = [];
  return {
    entries,
    async set(storeName, key, value) {
      const previous = await store.get(storeName, key);
      entries.push({ store: storeName, key: String(key), previous, written: value });
      await store.set(storeName, key, value);
      return value;
    },
    async rollback() {
      let kept = 0;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (isCounter(entry.store, entry.key)) {
          // A sum: subtract our delta from the current value instead of
          // comparing, so another tab's reviews are not thrown away.
          const next = revertCounter(entry.previous, entry.written, await store.get(entry.store, entry.key));
          if (next === null) await store.remove(entry.store, entry.key);
          else if (next) await store.set(entry.store, entry.key, next);
          continue;
        }
        // Another tab may have reviewed the card after our write: reverting
        // would erase that review, so keep the newer value and report it.
        if (!sameValue(await store.get(entry.store, entry.key), entry.written)) {
          kept += 1;
          continue;
        }
        if (entry.previous === undefined || entry.previous === null) await store.remove(entry.store, entry.key);
        else await store.set(entry.store, entry.key, entry.previous);
      }
      entries.length = 0;
      return { kept };
    },
  };
}

const zeroSummary = (collectionId) => ({
  cancelled: true, collectionId, added: 0, updated: 0, skipped: 0, collection: null,
  media: { count: 0, bytes: 0 }, rolledBack: true,
});

/** Puts back every media row the cancelled import saved or overwrote. */
async function rollbackMedia(mediaStore, collectionId, before, names) {
  for (const name of names) {
    const previous = before.get(name);
    if (previous) await mediaStore.putRow?.(previous);
    else await mediaStore.remove?.(collectionId, name);
  }
}

/**
 * Imports (or re-imports) a package into the app.
 * Options: name, now, store, media, targetCollectionId, deckIds, mapping,
 *          onProgress({ phase, done, total }), isCancelled() -> boolean.
 *
 * Two phases: plan (reads the deck, decides every merge, writes nothing) and
 * commit (media + cards + stats, journaled). A cancel at any point returns
 * `{ cancelled: true, rolledBack: true }` with the stores untouched.
 */
export async function importCollection(result, {
  name = 'Anki', now = Date.now(), store = storage, media, targetCollectionId,
  deckIds, mapping, onProgress, isCancelled,
} = {}) {
  if (!result?.ok) throw new Error(`anki: cannot import a package that failed to read (${result?.error?.code ?? 'unknown'})`);
  const mediaStore = media ?? createMediaStore();
  // The byte budget guards ONE import attempt: a retry with the same preview
  // reads the same media again and must not be refused for it.
  result.resetBudget?.();
  const cancelled = () => (typeof isCancelled === 'function' ? Boolean(isCancelled()) : false);
  const report = (phase, done, total) => {
    if (typeof onProgress === 'function') onProgress({ phase, done, total });
  };

  const target = await resolveTarget({ name, targetCollectionId, media: mediaStore });
  const collectionId = target.collectionId ?? collectionIdFor(name, now);
  const { collection, cards } = buildImport(result, { collectionId, name, now, deckIds, mapping });

  // Last review per original Anki card id, from the package's own revlog.
  const selectedAnkiCards = new Set(cards.map((card) => card.anki?.cardId).filter((id) => id != null));
  const packageRevlog = (result.revlog ?? []).filter((row) => selectedAnkiCards.has(row.cid));
  const revlogByCard = new Map();
  for (const row of packageRevlog) {
    const current = revlogByCard.get(row.cid) ?? 0;
    const at = revlogTimeOf(row.id);
    if (at > current) revlogByCard.set(row.cid, at);
  }

  await mediaStore.persist?.();

  // Media: only what the selected cards need (audio/images referenced). The
  // bytes are read and stored one file at a time in the commit, so a package's
  // audio never sits whole in memory.
  const needed = new Set();
  for (const card of cards) {
    for (const file of [...(card.media ?? []), ...(card.ankiSounds?.front ?? []), ...(card.ankiSounds?.back ?? [])]) {
      if (file && result.media?.[file]) needed.add(file);
    }
  }

  // Plan: one read-only pass that decides every merge, so a cancel before the
  // commit writes nothing at all.
  const plan = [];
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let done = 0;
  for (const card of cards) {
    if (cancelled()) return zeroSummary(collectionId);
    const existing = await store.get('srs', card.id);
    const incomingReviewed = revlogByCard.get(card.anki.cardId) ?? Number(card.anki.noteMod ?? 0) * 1000;
    const merged = mergeCard(existing, card, incomingReviewed);
    if (merged.action === 'added') added += 1;
    else if (merged.action === 'updated') updated += 1;
    else skipped += 1;
    if (merged.action !== 'skipped') plan.push({ id: card.id, card: merged.card });
    done += 1;
    if (done % 25 === 0) {
      report('cards', done, cards.length);
      await yieldToUi();
    }
  }
  if (cards.length) report('cards', cards.length, cards.length);

  // Commit (receipt, media, cards, stats). Every write is journaled and any
  // failure — a quota error, a broken disk — rolls back exactly like Cancel:
  // the receipt is restored/removed last, so the collection is never left with
  // cards and stats but no receipt.
  const journal = createJournal(store);
  const previousRecord = target.previous ?? null;
  const beforeMedia = new Map(((await mediaStore.rows?.(collectionId)) ?? []).map((row) => [row.name, row]));
  const savedNames = [];
  let receipt = false;
  let saved = { count: 0, bytes: 0 };

  const restoreReceipt = async () => {
    if (!receipt) return;
    if (previousRecord) await mediaStore.putCollection?.(previousRecord);
    else await mediaStore.removeCollection?.(collectionId);
    receipt = false;
  };
  const rollbackAll = async () => {
    const result = await journal.rollback();
    await rollbackMedia(mediaStore, collectionId, beforeMedia, savedNames);
    await restoreReceipt();
    return result;
  };

  try {
    // Recoverable receipt BEFORE any card or media is written: if the app dies
    // now, the collection is recognisable (and undoable) on the next open. It
    // starts from the previous receipt, so a re-import that dies keeps the
    // memory of what earlier imports added (revlogSeen, statsAdded).
    const pendingRecord = (extra = {}) => ({
      ...previousRecord,
      ...collection,
      importedAt: previousRecord?.importedAt ?? now,
      updatedAt: now,
      pending: true,
      ...extra,
    });
    await mediaStore.putCollection?.(pendingRecord());
    receipt = true;

    // Media first, one file at a time: only the file being stored is in memory,
    // and `savedNames` lets a cancel or a quota error undo exactly those.
    let mediaDone = 0;
    for (const fileName of needed) {
      if (cancelled()) {
        await rollbackAll();
        return zeroSummary(collectionId);
      }
      const info = result.media[fileName];
      const bytes = await result.readMedia(fileName);
      const written = await mediaStore.save(collectionId, [{ name: fileName, bytes, mime: info.mime ?? mediaMime(fileName) }]);
      savedNames.push(fileName);
      saved = { count: saved.count + Number(written?.count ?? 0), bytes: saved.bytes + Number(written?.bytes ?? 0) };
      mediaDone += 1;
      report('media', mediaDone, needed.size);
    }
    if (cancelled()) {
      await rollbackAll();
      return zeroSummary(collectionId);
    }

    let written = 0;
    for (const step of plan) {
      if (cancelled()) {
        await rollbackAll();
        return zeroSummary(collectionId);
      }
      await journal.set('srs', step.id, step.card);
      written += 1;
      if (written % 25 === 0) {
        report('cards', written, plan.length);
        await yieldToUi();
      }
    }

    // Revlog -> daily stats and streak days, only rows never imported before.
    // The pending receipt learns the same deltas before they are written, so a
    // tab that dies during the stats still knows what this import added.
    const revlogResult = await importRevlog(packageRevlog, {
      store,
      collectionId,
      seen: previousRecord?.revlogSeen ?? [],
      journal,
      onStats: async ({ seen, statsAdded }) => {
        await mediaStore.putCollection?.(pendingRecord({
          revlogSeen: seen,
          statsAdded: mergeStatsAdded(previousRecord?.statsAdded, statsAdded),
        }));
      },
    });
    if (cancelled()) {
      await rollbackAll();
      return zeroSummary(collectionId);
    }

    // Collection record: totals across everything stored for this collection.
    const allRows = (await store.list('srs')).map((row) => row.value).filter(Boolean);
    const ownCards = allRows.filter((card) => card.anki?.collectionId === collectionId);
    const counts = stateCounts(ownCards.map((card) => ({ ...card, reps: card.anki?.converted ? card.reviews : card.reps })));
    counts.notes = new Set(ownCards.map((card) => card.anki?.noteGuid).filter(Boolean)).size || (result.stats?.notes ?? 0);
    counts.media = Object.keys(result.media ?? {}).length;
    const statsAdded = mergeStatsAdded(previousRecord?.statsAdded, revlogResult.statsAdded);
    const record = {
      ...collection,
      importedAt: previousRecord?.importedAt ?? now,
      updatedAt: now,
      counts,
      mediaBytes: (await mediaStore.usage?.(collectionId))?.bytes ?? saved.bytes,
      revlogSeen: revlogResult.seen,
      statsAdded,
    };
    // Final receipt: everything above is durable before the pending mark goes.
    await mediaStore.putCollection?.(record);
    receipt = false;
    return {
      collectionId,
      collection: record,
      added,
      updated,
      skipped,
      cancelled: false,
      media: saved,
      revlogAdded: revlogResult.added,
      deckIds: deckIds ? [...deckIds] : null,
    };
  } catch (error) {
    await rollbackAll();
    throw error;
  }
}

function mergeStatsAdded(previous, added) {
  const out = { days: { ...(previous?.days ?? {}) }, gameDays: { ...(previous?.gameDays ?? {}) } };
  for (const [day, count] of Object.entries(added?.days ?? {})) out.days[day] = (out.days[day] ?? 0) + count;
  for (const [day, count] of Object.entries(added?.gameDays ?? {})) out.gameDays[day] = (out.gameDays[day] ?? 0) + count;
  return out;
}

const ZERO_STATS = () => ({ reviews: 0, lessons: 0, readings: 0, strokes: 0, minutes: 0 });

/** Adds the unseen rows of an Anki revlog to daily stats and streak days. */
export async function importRevlog(revlog, { store = storage, collectionId, seen = [], journal = null, onStats } = {}) {
  const seenSet = new Set(seen.map(Number));
  const days = {};
  let added = 0;
  for (const row of revlog ?? []) {
    const id = Number(row.id);
    if (!Number.isFinite(id) || seenSet.has(id)) continue;
    seenSet.add(id);
    added += 1;
    const at = revlogTimeOf(id); // ids are epoch ms (older app builds: `ms * 1000 + n`)
    const key = localDayKey(new Date(at));
    days[key] = (days[key] ?? 0) + 1;
  }
  const gameDays = {};
  for (const [key, count] of Object.entries(days)) {
    const dayNumber = localDayNumber(new Date(`${key}T12:00:00`));
    gameDays[dayNumber] = (gameDays[dayNumber] ?? 0) + count;
  }
  const statsAdded = { days, gameDays };
  // Deltas are known before the first write: the caller's receipt can note them
  // first, so a tab that dies during the stats still knows what was added.
  if (onStats) await onStats({ seen: [...seenSet], statsAdded, added });
  const write = (storeName, key, value) => (journal ? journal.set(storeName, key, value) : store.set(storeName, key, value));
  for (const [key, count] of Object.entries(days)) {
    const current = (await store.get('progress', `stats:${key}`)) ?? ZERO_STATS();
    await write('progress', `stats:${key}`, { ...ZERO_STATS(), ...current, reviews: Number(current.reviews ?? 0) + count });
  }
  if (Object.keys(gameDays).length) await addGameDays(store, gameDays, journal);
  return { seen: [...seenSet], statsAdded, added };
}

/** Longest run of consecutive studied days ending at the latest one. */
function longestRun(days) {
  const studied = Object.keys(days ?? {}).map(Number).filter((day) => days[day] > 0).sort((a, b) => a - b);
  let run = 0;
  if (!studied.length) return run;
  let expected = studied.at(-1);
  for (let i = studied.length - 1; i >= 0; i -= 1) {
    if (studied[i] !== expected) break;
    run += 1;
    expected -= 1;
  }
  return run;
}

/** Longest run of consecutive studied days anywhere in the history. */
function bestRun(days) {
  const studied = Object.keys(days ?? {}).map(Number).filter((day) => days[day] > 0).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of studied) {
    run = previous !== null && day === previous + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}

async function addGameDays(store, gameDays, journal = null) {
  const state = await store.get('gamification', 'state');
  if (!state) return;
  const days = { ...(state.days ?? {}) };
  for (const [day, count] of Object.entries(gameDays)) days[day] = (days[day] ?? 0) + count;
  // Longest run ending at the latest studied day, so imported history counts
  // toward the streak without inventing extra days.
  const run = longestRun(days);
  const studied = Object.keys(days).map(Number).filter((day) => days[day] > 0).sort((a, b) => a - b);
  const lastDay = studied.length ? Math.max(Number(state.lastDay ?? 0), studied.at(-1)) : state.lastDay;
  const streak = Math.max(Number(state.streak ?? 0), run);
  const value = {
    ...state,
    days,
    lastDay,
    streak,
    bestStreak: Math.max(Number(state.bestStreak ?? 0), streak),
  };
  if (journal) await journal.set('gamification', 'state', value);
  else await store.set('gamification', 'state', value);
}

async function subtractGameDays(store, gameDays) {
  const state = await store.get('gamification', 'state');
  if (!state) return;
  const days = { ...(state.days ?? {}) };
  for (const [day, count] of Object.entries(gameDays ?? {})) {
    days[day] = Math.max(0, Number(days[day] ?? 0) - count);
    if (!days[day]) delete days[day];
  }
  const studied = Object.keys(days).map(Number).filter((day) => days[day] > 0).sort((a, b) => a - b);
  await store.set('gamification', 'state', {
    ...state,
    days,
    // Undoing the import lowers the streak it had created, never another tab's.
    lastDay: studied.length ? studied.at(-1) : 0,
    streak: Math.min(Number(state.streak ?? 0), longestRun(days)),
    bestStreak: Math.min(Number(state.bestStreak ?? 0), bestRun(days)),
  });
}

/** Undo: removes the cards and media of one collection; own cards untouched. */
export async function undoCollection(collectionId, { store = storage, media } = {}) {
  const mediaStore = media ?? createMediaStore();
  const record = (await mediaStore.getCollection?.(collectionId)) ?? null;
  // 1. Stats first: the receipt stays until the subtraction is on disk, so a
  // failure here leaves the collection recognisable and undoable.
  if (record?.statsAdded && !record.statsReverted) {
    for (const [key, count] of Object.entries(record.statsAdded.days ?? {})) {
      const current = await store.get('progress', `stats:${key}`);
      if (current) {
        await store.set('progress', `stats:${key}`, {
          ...ZERO_STATS(), ...current, reviews: Math.max(0, Number(current.reviews ?? 0) - count),
        });
      }
    }
    await subtractGameDays(store, record.statsAdded.gameDays);
    await mediaStore.putCollection?.({ ...record, statsReverted: true });
  }
  // 2. Cards.
  const rows = (await store.list('srs')).map((row) => row.value).filter(Boolean);
  let removed = 0;
  for (const card of rows) {
    if (card.anki?.collectionId !== collectionId) continue;
    await store.remove('srs', card.id);
    removed += 1;
  }
  // 3. Media and the receipt, last.
  const mediaRemoved = (await mediaStore.deleteCollection?.(collectionId)) ?? { files: 0, bytes: 0 };
  return { removed, media: mediaRemoved };
}

/** «Mis colecciones de Anki»: records with live card counts and media space. */
export async function listCollections({ store = storage, media } = {}) {
  const mediaStore = media ?? createMediaStore();
  const records = (await mediaStore.listCollections?.()) ?? [];
  const rows = (await store.list('srs')).map((row) => row.value).filter(Boolean);
  const counts = new Map();
  for (const card of rows) {
    const id = card.anki?.collectionId;
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const out = [];
  for (const record of records) {
    const usage = (await mediaStore.usage?.(record.id)) ?? { count: 0, bytes: record.mediaBytes ?? 0 };
    const cards = counts.get(record.id) ?? 0;
    // A record left without cards (e.g. cards removed elsewhere) is hidden,
    // except an interrupted import (pending receipt): that one must be visible
    // so it can be undone.
    if (!cards && !usage.count && !record.pending) continue;
    out.push({
      id: record.id,
      name: record.name,
      importedAt: record.importedAt ?? 0,
      updatedAt: record.updatedAt ?? record.importedAt ?? 0,
      cards,
      mediaBytes: Number(usage.bytes ?? 0),
      mediaFiles: Number(usage.count ?? 0),
      decks: record.decks ?? [],
      counts: record.counts ?? null,
      models: record.models ?? {},
    });
  }
  return out.sort((a, b) => Number(b.importedAt ?? 0) - Number(a.importedAt ?? 0));
}
