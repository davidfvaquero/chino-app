/**
 * phrases.test.mjs — sentence cards (Refold mining, step 11).
 *
 * Guards the phrase deck rules in src/srs.js:
 *   - addPhrase() writes a `kind: 'phrase'` card and dedupes like words;
 *   - the daily cap (10 new sentences per local calendar day) and its reset;
 *   - legacy word cards (no `kind`) keep working untouched — migration;
 *   - phrase cards count against the review screen's daily new-card cap;
 *   - src/phrase.js entry shape + i+1 word candidates.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeck,
  addToReview,
  makeCard,
  isPhraseCard,
  countPhrasesToday,
  MAX_NEW_PHRASES_PER_DAY,
  PHRASE_KIND,
} from '../src/srs.js';
import { buildQueue } from '../src/review-queue.js';
import { phraseEntry, unknownWordCandidates } from '../src/phrase.js';
import { memoryDriver, createStorage } from '../src/storage.js';

/** Local noon of a fixed day, so the local-day maths never straddles midnight. */
const DAY_NOON = new Date(2026, 11, 29, 12, 0, 0).getTime();
const NEXT_DAY = new Date(2026, 11, 30, 12, 0, 0).getTime();

const sentence = (n) => ({
  hanzi: `今天天气很好${n}`,
  pinyin: `jīn tiān tiān qì hěn hǎo ${n}`,
  translation: [`El tiempo es bueno hoy ${n}`],
  source: 'reading',
  sourceDetail: 'reading-01',
});

test('addPhrase writes a phrase card with pinyin and the Spanish translation', async () => {
  const deck = createDeck(createStorage(memoryDriver()));
  const result = await deck.addPhrase(phraseEntry(sentence(1)), { now: DAY_NOON });

  assert.equal(result.created, true);
  assert.equal(result.limited, false);
  assert.equal(result.card.kind, PHRASE_KIND);
  assert.equal(result.card.hanzi, '今天天气很好1');
  assert.equal(result.card.pinyin, 'jīn tiān tiān qì hěn hǎo 1');
  assert.deepEqual(result.card.meaningEs, ['El tiempo es bueno hoy 1']);
  assert.equal(result.card.due, DAY_NOON, 'a new phrase is due now');
  assert.equal(isPhraseCard(result.card), true);
});

test('saving the same sentence twice is a no-op (dedupe by hanzi + reading)', async () => {
  const deck = createDeck(createStorage(memoryDriver()));
  const first = await deck.addPhrase(phraseEntry(sentence(2)), { now: DAY_NOON });
  const second = await deck.addPhrase(phraseEntry(sentence(2)), { now: DAY_NOON });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.limited, false);
  assert.equal((await deck.listCards()).length, 1);
});

test(`the daily cap stops at ${MAX_NEW_PHRASES_PER_DAY} new sentences`, async () => {
  const deck = createDeck(createStorage(memoryDriver()));
  for (let i = 0; i < MAX_NEW_PHRASES_PER_DAY; i += 1) {
    const res = await deck.addPhrase(phraseEntry(sentence(`cap${i}`)), { now: DAY_NOON });
    assert.equal(res.created, true, `sentence ${i} should be saved`);
  }
  const blocked = await deck.addPhrase(phraseEntry(sentence('cap-extra')), { now: DAY_NOON });

  assert.equal(blocked.created, false);
  assert.equal(blocked.card, null);
  assert.equal(blocked.limited, true);
  assert.equal(blocked.used, MAX_NEW_PHRASES_PER_DAY);
  assert.equal((await deck.listCards()).length, MAX_NEW_PHRASES_PER_DAY, 'nothing extra was written');
});

test('the cap resets on the next local calendar day', async () => {
  const deck = createDeck(createStorage(memoryDriver()));
  for (let i = 0; i < MAX_NEW_PHRASES_PER_DAY; i += 1) {
    await deck.addPhrase(phraseEntry(sentence(`day1-${i}`)), { now: DAY_NOON });
  }
  const tomorrow = await deck.addPhrase(phraseEntry(sentence('day2')), { now: NEXT_DAY });

  assert.equal(tomorrow.created, true);
  assert.equal(countPhrasesToday(await deck.listCards(), NEXT_DAY), 1);
});

test('maxPerDay: 0 disables sentence mining', async () => {
  const deck = createDeck(createStorage(memoryDriver()));
  const res = await deck.addPhrase(phraseEntry(sentence('off')), { now: DAY_NOON, maxPerDay: 0 });
  assert.equal(res.limited, true);
  assert.equal((await deck.listCards()).length, 0);
});

test('migration: legacy word cards have no kind and are never counted as phrases', async () => {
  const store = createStorage(memoryDriver());
  const deck = createDeck(store);
  // A card written by an older version: no `kind`, no `learning` field.
  const legacy = makeCard({ id: 42, hanzi: '你好', pinyin: 'nǐ hǎo', english: ['hello'] }, DAY_NOON);
  delete legacy.kind;
  delete legacy.unknownWord;
  delete legacy.learning;
  await store.set('srs', legacy.id, legacy);

  assert.equal(isPhraseCard(legacy), false);
  assert.equal(countPhrasesToday([legacy], DAY_NOON), 0);

  const cards = await deck.listCards();
  assert.equal(cards.length, 1);
  const resumed = await deck.answer(legacy.id, 'good', DAY_NOON);
  assert.equal(resumed.reviews, 1, 'the legacy card still grades');
  assert.ok(resumed.due > DAY_NOON);

  const word = await deck.addToReview({ hanzi: '再见', pinyin: 'zài jiàn', english: ['goodbye'], source: 'dict' });
  assert.equal(word.created, true, 'word cards keep their own path');
  assert.equal(word.card.kind, null);
});

test('phrase cards share the review screen daily new-card cap', async () => {
  const now = DAY_NOON;
  const phraseCard = {
    ...makeCard(phraseEntry(sentence('queue')), now),
    kind: PHRASE_KIND,
  };
  const built = buildQueue({ cards: [phraseCard], now, newLimit: 0, newToday: 0 });
  assert.equal(built.queue.length, 0, 'no allowance -> no new phrase today');
  assert.equal(built.skippedNew, 1);

  const allowed = buildQueue({ cards: [phraseCard], now, newLimit: 2, newToday: 0 });
  assert.equal(allowed.queue.length, 1);
  assert.equal(allowed.queue[0].id, phraseCard.id);
});

test('phraseEntry: keeps the sentence, drops empty glosses, marks the i+1 word', async () => {
  const entry = phraseEntry({
    hanzi: '我喜欢中国菜',
    pinyin: 'wǒ xǐ huān zhōng guó cài',
    translation: ['Me gusta la comida china', '  ', null],
    source: 'dialogue',
    sourceDetail: 'dialogue-01',
    unknownWord: '中国',
  });
  assert.equal(entry.hanzi, '我喜欢中国菜');
  assert.deepEqual(entry.meaningEs, ['Me gusta la comida china']);
  assert.deepEqual(entry.english, ['Me gusta la comida china']);
  assert.equal(entry.source, 'dialogue');
  assert.equal(entry.unknownWord, '中国');
  assert.equal(entry.kind, undefined, 'addPhrase adds the kind, the entry stays plain');
});

test('unknownWordCandidates: words in order, no punctuation, no duplicates', async () => {
  const words = await unknownWordCandidates('我喜欢中国菜，中国菜很好吃。', {
    segmentFn: async () => ['我', '喜欢', '中国', '菜', '，', '中国', '菜', '很', '好吃', '。'],
  });
  assert.deepEqual(words, ['我', '喜欢', '中国', '菜', '很', '好吃']);
});
