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
import { sm2FromCard, mediaMime } from './package.js';
import { renderNote, extractMedia, plainText } from './template.js';
import { createMediaStore } from './media-store.js';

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

/** Deck name for a card: its own deck (`odid` when filtered), else the first. */
function deckNameOf(card, decks) {
  const wanted = Number(card.odid) > 0 ? Number(card.odid) : Number(card.did);
  return decks.find((deck) => deck.id === wanted)?.name ?? decks[0]?.name ?? '';
}

/**
 * Pure: every review card the package produces (no storage, no media bytes).
 * `mediaUrl` is not used: image sources stay as `data-media` names.
 */
export function buildImport(result, { collectionId, name = '', now = Date.now() } = {}) {
  const notes = new Map((result?.notes ?? []).map((note) => [note.id, note]));
  const models = new Map((result?.models ?? []).map((model) => [model.id, model]));
  const decks = result?.decks ?? [];
  const cards = [];
  for (const card of result?.cards ?? []) {
    const note = notes.get(card.nid);
    const model = models.get(note?.mid);
    if (!note || !model) continue;
    const adapted = modelAsCard(model);
    const deckName = deckNameOf(card, decks);
    const noteForRender = {
      flds: note.fields,
      tags: note.tags,
      deckName,
    };
    const sides = model.kind === 'cloze' ? clozeSides(model, note, card, adapted) : [card.ord ?? 0];
    for (const ord of sides) {
      const front = renderNote({ model: adapted, note: noteForRender, card: { ord }, side: 'front' });
      const back = renderNote({ model: adapted, note: noteForRender, card: { ord }, side: 'back' });
      const planned = sm2FromCard(card, { crt: result.crt ?? 0 });
      const media = [...new Set([...extractMedia(front.html), ...extractMedia(back.html), ...front.sounds, ...back.sounds])];
      cards.push({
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
        firstReviewedAt: null,
        reviews: planned.reps,
        ease: planned.ease,
        reps: planned.reps,
        lapses: planned.lapses,
        interval: planned.interval,
        due: planned.due ?? now,
        learning: planned.learning,
        suspended: planned.suspended,
        lastReviewed: null,
        lastRating: null,
        anki: {
          collectionId,
          noteGuid: note.guid,
          ord,
          modelId: model.id,
          clozeOrd: model.kind === 'cloze' ? ord + 1 : null,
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
      });
    }
  }
  const collection = {
    id: collectionId,
    name: name || collectionId,
    importedAt: now,
    format: result?.format ?? null,
    deckNames: decks.map((deck) => deck.name),
    models: Object.fromEntries(
      (result?.models ?? []).map((model) => [model.id, { name: model.name, kind: model.kind, css: model.css ?? '' }]),
    ),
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
