/**
 * import-deck.js — turn a packet read by src/anki/package.js into review cards.
 *
 * The renderer (src/anki/template.js) runs HERE, at import time, on this
 * device: every card stores its two finished, sanitised sides
 * (`ankiFront` / `ankiBack`). That is deliberate — the review screen never
 * needs the note type, the template or the package again, and a card that
 * arrives on another device through the account sync still shows its text.
 * Only the audio and images stay local (src/anki/media-store.js); the card
 * keeps their file names and the screen resolves them to blob: URLs.
 *
 * Every card is marked `anki: { collectionId, noteGuid, ord }` and its id is
 * derived from exactly those three values, so importing the same package twice
 * never duplicates a card.
 *
 * Anki's structure maps 1:1:
 *   - one card per (note, template) — the siblings of a note;
 *   - a cloze note type gets one card per `{{cN::…}}` hole it actually uses
 *     (ord 0..n-1, hole number ord+1), like Anki creates a card per cloze;
 *   - the scheduling state comes from sm2FromCard(): new / learning / review
 *     with interval, ease, lapses and due, and suspended cards stay suspended.
 *
 * Exports:
 *   collectionIdFor(name, now) -> string
 *   buildImport(result, { collectionId, name, now }) -> { collection, cards }
 *   importDeck(result, { name, now, store, media, onProgress }) -> summary
 */
import storage from '../storage.js';
import { sm2FromCard, mediaMime, stripAnki, revlogTimeOf } from './package.js';
import { renderNote, extractMedia, plainText } from './template.js';
import { createMediaStore } from './media-store.js';
import { tonelessKey } from '../pinyin.js';

/** Stable, readable id: deck name slug + time, never colliding with a word card. */
export function collectionIdFor(name, now = Date.now()) {
  const slug = String(name ?? 'anki')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'anki';
  return `anki-${slug}-${now.toString(36)}`;
}

const modelAsCard = (model) => ({
  ...model,
  type: model.kind === 'cloze' ? 1 : 0,
  flds: model.fields ?? [],
  tmpls: model.templates ?? [],
});

const RATING_BY_EASE = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };

/** The note type this app writes for its own cards (src/anki/exporter.js). */
const OWN_MODEL_ID = 9900000001;
const isOwnModel = (model) => Number(model?.id) === OWN_MODEL_ID || asText(model?.name) === 'Chino app';
const asText = (value) => (value === null || value === undefined ? '' : String(value));

/** Deck name for a card: its own deck (`odid` when filtered), else the first. */
function deckNameOf(card, decks) {
  const wanted = Number(card.odid) > 0 ? Number(card.odid) : Number(card.did);
  return decks.find((deck) => deck.id === wanted)?.name ?? decks[0]?.name ?? '';
}

/**
 * Pure: every review card the package produces (no storage, no media bytes).
 * `mediaUrl` is not used: image sources stay as `data-media` names.
 *
 * Options:
 *   deckIds: Set/array of deck ids to import (default: all decks)
 *   mapping:  { [modelId]: { convert: true, fields: { hanzi, pinyin, meaning, example } } }
 *             Converts those note types into word cards of the app (they keep
 *             their `anki` metadata so re-import and export still match them).
 */
export function buildImport(result, { collectionId, name = '', now = Date.now(), deckIds, mapping } = {}) {
  const notes = new Map((result?.notes ?? []).map((note) => [note.id, note]));
  const models = new Map((result?.models ?? []).map((model) => [model.id, model]));
  const decks = result?.decks ?? [];
  const allowedDecks = deckIds ? new Set(Array.from(deckIds).map(Number)) : null;
  // First/last review per package card, straight from the revlog (ids are ms).
  const revlogByCard = new Map();
  for (const row of result?.revlog ?? []) {
    const cid = Number(row.cid);
    const at = revlogTimeOf(row.id);
    const current = revlogByCard.get(cid);
    if (!current) revlogByCard.set(cid, { first: at, last: at, lastId: Number(row.id), lastEase: Number(row.ease) });
    else {
      if (at < current.first) current.first = at;
      if (at >= current.last) {
        current.last = at;
        current.lastId = Number(row.id);
        current.lastEase = Number(row.ease);
      }
    }
  }
  const cards = [];
  for (const card of result?.cards ?? []) {
    if (allowedDecks && !allowedDecks.has(Number(card.did))) continue;
    const note = notes.get(card.nid);
    const model = models.get(note?.mid);
    // A note type whose configuration could not be decoded would import empty
    // faces: skip it and let the preview warn instead.
    if (!note || !model || model.unsupported) continue;
    const adapted = modelAsCard(model);
    const deckName = deckNameOf(card, decks);
    const noteForRender = {
      flds: note.fields,
      tags: note.tags,
      deckName,
    };
    const sides = model.kind === 'cloze' ? clozeSides(model, note, card, adapted) : [card.ord ?? 0];
    const modelMapping = mapping?.[model.id] ?? mapping?.[String(model.id)];
    for (const ord of sides) {
      const front = renderNote({ model: adapted, note: noteForRender, card: { ord }, side: 'front' });
      const back = renderNote({ model: adapted, note: noteForRender, card: { ord }, side: 'back' });
      const planned = sm2FromCard(card, { crt: result.crt ?? 0 });
      const chino = planned.chino ?? {};
      const rev = revlogByCard.get(Number(card.id)) ?? null;
      const numberOr = (value, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== undefined && value !== '' ? Number(value) : fallback);
      const media = [...new Set([...extractMedia(front.html), ...extractMedia(back.html), ...front.sounds, ...back.sounds])];
      let record = {
        id: `anki:${collectionId}:${note.guid}:${ord}`,
        kind: 'anki',
        source: 'anki',
        sourceDetail: name || collectionId,
        hanzi: '',
        simp: '',
        trad: '',
        pinyin: '',
        pinyinNumeric: '',
        english: [],
        defs: [],
        meaningEs: [],
        unknownWord: null,
        addedAt: now,
        firstReviewedAt: rev ? rev.first : null,
        reviews: numberOr(chino.reviews, planned.reps),
        ease: planned.ease,
        reps: numberOr(chino.reps, planned.reps),
        lapses: planned.lapses,
        interval: numberOr(chino.interval, planned.interval),
        due: planned.due ?? now,
        learning: planned.learning,
        suspended: planned.suspended,
        lastReviewed: rev ? rev.last : null,
        lastRating: rev ? (RATING_BY_EASE[rev.lastEase] ?? null) : null,
        anki: {
          collectionId,
          noteGuid: note.guid,
          ord,
          modelId: model.id,
          clozeOrd: model.kind === 'cloze' ? ord + 1 : null,
          cardId: card.id,
          noteId: note.id,
          noteMod: note.mod ?? 0,
          cardMod: card.mod ?? 0,
          deckId: card.did,
          noteTags: note.tags ?? [],
        },
        ankiOrder: Number(card.due ?? 0),
        deckName,
        cardName: adapted.tmpls[ord]?.name ?? '',
        ankiFront: front.html,
        ankiBack: back.html,
        ankiSounds: { front: front.sounds, back: back.sounds },
        ankiTypes: front.typeFields,
        ankiAnswers: answersOf(adapted, note, front.typeFields),
        media,
      };
      if (isOwnModel(model)) {
        // Our own note type: give the phrase its Spanish meaning back instead
        // of leaving it as an Anki card with the text baked into the sides.
        record = ownCardFromFields(record, model, note, { name: name || collectionId });
      } else if (modelMapping?.convert) {
        const converted = convertToWordCard(record, model, note, modelMapping, { name: name || collectionId });
        record = converted;
      }
      cards.push(record);
    }
  }
  const collection = {
    id: collectionId,
    name: name || collectionId,
    importedAt: now,
    format: result?.format ?? null,
    crt: result?.crt ?? 0,
    deckNames: decks.map((deck) => deck.name),
    decks: decks.map((deck) => ({ id: deck.id, name: deck.name, path: deck.path, parent: deck.parent })),
    models: Object.fromEntries(
      (result?.models ?? []).map((model) => [
        model.id,
        {
          id: model.id,
          name: model.name,
          kind: model.kind,
          fields: model.fields ?? [],
          templates: model.templates ?? [],
          css: model.css ?? '',
          tags: model.tags ?? [],
        },
      ]),
    ),
    notes: result?.notes ?? [],
    revlog: result?.revlog ?? [],
    counts: {
      notes: result?.stats?.notes ?? result?.notes?.length ?? 0,
      cards: cards.length,
      new: cards.filter((entry) => !entry.reps).length,
      learning: cards.filter((entry) => entry.reps && entry.learning).length,
      review: cards.filter((entry) => entry.reps && !entry.learning).length,
      suspended: cards.filter((entry) => entry.suspended).length,
      media: result?.stats?.media ?? Object.keys(result?.media ?? {}).length,
    },
  };
  return { collection, cards };
}

/** Field value by name, as plain text (Anki HTML stripped). */
function fieldText(model, note, fieldName) {
  if (!fieldName) return '';
  const index = (model.fields ?? []).findIndex((field) => field.name === fieldName);
  if (index < 0) return '';
  return stripAnki(String(note.fields?.[index] ?? '')).text.trim();
}

/**
 * Rebuilds one of our own exported cards (note type "Chino app"): the phrase
 * keeps its kind and Spanish translation, so a round trip does not lose them.
 */
function ownCardFromFields(record, model, note, { name = '' } = {}) {
  const names = (model.fields ?? []).map((field) => field.name);
  const field = (fieldName, fallbackIndex) => {
    const index = names.indexOf(fieldName);
    const value = note.fields?.[index >= 0 ? index : fallbackIndex] ?? '';
    return stripAnki(String(value)).text.trim();
  };
  const hanzi = field('Hanzi', 0);
  const pinyin = field('Pinyin', 1);
  const meaning = field('Meaning', 2);
  const english = meaning ? meaning.split(/\s*[;；]\s*/).filter(Boolean) : [];
  const meaningEs = field('MeaningEs', 5);
  const flags = field('Tags', 4).split(/\s+/).filter(Boolean);
  return {
    ...record,
    kind: flags.includes('phrase') ? 'phrase' : null,
    hanzi,
    simp: hanzi,
    trad: hanzi,
    pinyin,
    pinyinNumeric: tonelessKey(pinyin),
    english,
    defs: english,
    meaningEs: meaningEs ? meaningEs.split(/\s*[;；]\s*/).filter(Boolean) : [],
    example: field('Example', 3),
    sourceDetail: name || record.sourceDetail,
  };
}

/**
 * Turns an Anki card into a word card of the app using a field mapping
 * (hanzi / pinyin / meaning / example). The card keeps `anki` metadata and
 * its media, so the review screen plays its audio through the media store.
 */
export function convertToWordCard(record, model, note, modelMapping, { name = '' } = {}) {
  const fields = modelMapping?.fields ?? {};
  const hanzi = fieldText(model, note, fields.hanzi) || stripAnki(String(note.fields?.[0] ?? '')).text.trim();
  const pinyin = fieldText(model, note, fields.pinyin);
  const meaning = fieldText(model, note, fields.meaning);
  const example = fieldText(model, note, fields.example);
  const trad = fieldText(model, note, fields.traditional) || hanzi;
  const english = meaning ? meaning.split(/\s*[;；]\s*/).filter(Boolean) : [];
  const word = {
    ...record,
    kind: null,
    hanzi,
    simp: hanzi,
    trad,
    pinyin,
    pinyinNumeric: tonelessKey(pinyin),
    english,
    defs: english,
    meaningEs: [],
    example,
    sourceDetail: name,
    anki: { ...record.anki, mapped: { ...fields }, converted: true },
  };
  delete word.ankiFront;
  delete word.ankiBack;
  delete word.ankiTypes;
  delete word.ankiAnswers;
  return word;
}

/**
 * A cloze note yields one card per hole it uses. The package already stores one
 * card per cloze in most cases; when it does not (or `{{c2::…}}` was added later
 * without regenerating the cards), the holes are read from the fields.
 */
function clozeSides(model, note, card, adapted) {
  const holes = new Set([Number(card.ord ?? 0)]);
  const text = (note.fields ?? []).join(' ');
  for (const match of text.matchAll(/\{\{c(\d+)::/g)) holes.add(Number(match[1]) - 1);
  // A cloze note type has one template but up to N holes: every hole is a card.
  return [...holes].filter((ord) => Number.isFinite(ord) && ord >= 0).sort((a, b) => a - b);
}

function answersOf(model, note, typeFields) {
  const names = (model.flds ?? []).map((field) => field.name);
  const answers = {};
  for (const field of typeFields ?? []) {
    const index = names.indexOf(field);
    answers[field] = index >= 0 ? plainText(note.fields?.[index] ?? '') : '';
  }
  return answers;
}

/**
 * Saves the collection, its media and its cards. Cards already in the deck
 * (same collection + note + ord) are skipped, so a re-import is a no-op.
 */
export async function importDeck(result, { name = '', now = Date.now(), store = storage, media, onProgress } = {}) {
  if (!result?.ok) throw new Error(`anki: cannot import a package that failed to read (${result?.error?.code ?? 'unknown'})`);
  const mediaStore = media ?? createMediaStore();
  // Re-importing a deck of the same name updates that collection instead of
  // creating a second one (its cards keep their ids).
  const previous = await mediaStore.listCollections?.();
  const sameName = (previous ?? []).find((record) => record?.name && record.name === name);
  const collectionId = sameName?.id ?? collectionIdFor(name, now);
  const { collection, cards } = buildImport(result, { collectionId, name, now });

  // Media never goes to the account: it stays in this browser's IndexedDB.
  await mediaStore.persist?.();
  const items = [];
  const seen = new Set();
  for (const [fileName, info] of Object.entries(result.media ?? {})) {
    if (seen.has(fileName)) continue;
    seen.add(fileName);
    const bytes = await result.readMedia(fileName);
    items.push({ name: fileName, bytes, mime: info.mime ?? mediaMime(fileName) });
  }
  const saved = await mediaStore.save(collectionId, items, { onProgress });

  let added = 0;
  let skipped = 0;
  for (const card of cards) {
    const existing = await store.get('srs', card.id);
    if (existing) {
      skipped += 1;
      continue;
    }
    await store.set('srs', card.id, card);
    added += 1;
  }
  collection.mediaBytes = saved.bytes;
  await mediaStore.putCollection?.(collection);
  return { collectionId, collection, added, skipped, media: saved };
}

/** Media names a stored card needs (for the "missing on this device" check). */
export function mediaNamesOf(card) {
  const sounds = [...(card?.ankiSounds?.front ?? []), ...(card?.ankiSounds?.back ?? [])];
  return [...new Set([...(card?.media ?? []), ...sounds])];
}
