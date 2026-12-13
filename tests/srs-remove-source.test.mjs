// Deck housekeeping: remove cards by origin (source + sourceDetail) and the
// addMany contract the "class list" screen builds on.
// Run with `npm test` (node --test tests/).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDeck, removeBySource } from '../src/srs.js';
import { memoryDriver, createStorage } from '../src/storage.js';

const T0 = 1_700_000_000_000;

function freshDeck() {
  return createDeck(createStorage(memoryDriver()));
}

test('addMany keeps source/sourceDetail and reports created vs already present', async () => {
  const deck = freshDeck();
  const entries = [
    { hanzi: '你', pinyin: 'nǐ', english: 'you', source: 'class', sourceDetail: 'lesson-01' },
    { hanzi: '好', pinyin: 'hǎo', english: 'good', source: 'class', sourceDetail: 'lesson-01' },
    // Same word + reading as the first one: dedupe, even with another id.
    { id: 'dup', hanzi: '你', pinyin: 'nǐ', defs: ['you'], source: 'class', sourceDetail: 'lesson-01' },
  ];

  const { results, createdCards } = await deck.addMany(entries, { now: T0 });

  assert.equal(results.length, 3);
  assert.equal(createdCards.length, 2, 'duplicate hanzi + reading is not added twice');
  assert.equal(results.length - createdCards.length, 1, 'already-present count is derivable');
  assert.deepEqual(results.map((r) => r.created), [true, true, false]);

  const cards = await deck.listCards();
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.equal(card.source, 'class');
    assert.equal(card.sourceDetail, 'lesson-01');
  }

  // A second call over the already-present entries creates nothing.
  const again = await deck.addMany(entries, { now: T0 });
  assert.equal(again.createdCards.length, 0);
  assert.equal(again.results.length - again.createdCards.length, 3);
});

test('removeBySource deletes only cards with that exact source + sourceDetail', async () => {
  const store = createStorage(memoryDriver());
  const deck = createDeck(store);
  await deck.addMany(
    [
      { hanzi: '一', pinyin: 'yī', english: ['one'], source: 'class', sourceDetail: 'lesson-01' },
      { hanzi: '二', pinyin: 'èr', english: ['two'], source: 'class', sourceDetail: 'lesson-01' },
      { hanzi: '三', pinyin: 'sān', english: ['three'], source: 'class', sourceDetail: 'lesson-02' },
      { hanzi: '四', pinyin: 'sì', english: ['four'], source: 'reading', sourceDetail: 'lesson-01' },
      { hanzi: '五', pinyin: 'wǔ', english: ['five'], source: 'class' },
    ],
    { now: T0 },
  );
  assert.equal((await deck.listCards()).length, 5);

  const removed = await deck.removeBySource('class', 'lesson-01');

  assert.equal(removed, 2, 'returns how many cards were removed');
  const left = await deck.listCards();
  assert.deepEqual(left.map((c) => c.hanzi).sort(), ['三', '五', '四'].sort());

  // Same source but other sourceDetail, other source with same detail and the
  // class card with a null detail all survive.
  assert.ok(left.some((c) => c.source === 'class' && c.sourceDetail === 'lesson-02'));
  assert.ok(left.some((c) => c.source === 'reading' && c.sourceDetail === 'lesson-01'));
  assert.ok(left.some((c) => c.source === 'class' && c.sourceDetail === null));

  // Persisted: a fresh deck over the same storage sees the same deck.
  const reloaded = createDeck(store);
  assert.equal((await reloaded.listCards()).length, 3, 'removal is persisted through storage');
  assert.equal(await deck.removeBySource('class', 'lesson-01'), 0, 'nothing left to remove');
});

test('removeBySource returns 0 when nothing matches', async () => {
  const deck = freshDeck();
  await deck.addToReview({ hanzi: '六', pinyin: 'liù', english: ['six'], source: 'dict' }, { now: T0 });

  assert.equal(await deck.removeBySource('class', 'lesson-01'), 0);
  assert.equal(await deck.removeBySource('dict', 'nope'), 0, 'source without that detail');
  assert.equal((await deck.listCards()).length, 1, 'the non-matching card stays');

  // The module-level export over the default (memory here) storage also answers 0.
  assert.equal(await removeBySource('anything', 'anything'), 0);
});

test('removeBySource with null detail removes class cards added without a detail', async () => {
  const deck = freshDeck();
  await deck.addToReview({ hanzi: '七', pinyin: 'qī', english: ['seven'], source: 'class' }, { now: T0 });
  await deck.addToReview(
    { hanzi: '八', pinyin: 'bā', english: ['eight'], source: 'class', sourceDetail: 'lesson-03' },
    { now: T0 },
  );

  assert.equal(await deck.removeBySource('class'), 1, 'default sourceDetail is null');
  const left = await deck.listCards();
  assert.deepEqual(left.map((c) => c.sourceDetail), ['lesson-03']);
});
