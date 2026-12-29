// scripts/check-sentences-es.mjs
//
// Finds sentences in public/data/es/sentences/ that are marked as Spanish but
// are still in English. Used by tests/sentences-es.test.mjs and runnable by
// hand:
//
//   node scripts/check-sentences-es.mjs          # summary + ids
//   node scripts/check-sentences-es.mjs --json   # machine-readable list
//
// The detector is a simple list of frequent English function words (articles,
// pronouns, auxiliaries, prepositions). Words that are also common Spanish
// words ("no", "a", "me", "he", "has", "son", "sea", "tan", "pie", "red"…) are
// deliberately left out so a correct Spanish sentence never trips it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ES = path.join(ROOT, 'public', 'data', 'es', 'sentences');
const EXAMPLES = path.join(ROOT, 'public', 'data', 'examples');

// Words that occur in everyday English but are not Spanish words.
export const ENGLISH_WORDS = new Set([
  'the', 'is', 'are', 'you', 'your', 'yours', 'myself', 'yourself', 'himself', 'herself', 'ourselves', 'themselves',
  'of', 'and', 'it', 'its', 'that', 'this', 'these', 'those', 'with', 'for', 'have', 'have', 'does', 'did',
  'not', 'was', 'were', 'will', 'would', 'can', 'could', 'should', 'must', 'may', 'might', 'shall',
  'what', 'where', 'when', 'who', 'whom', 'whose', 'which', 'how', 'why', 'there', 'here',
  'they', 'them', 'their', 'she', 'his', 'her', 'hers', 'we', 'our', 'ours', 'us', 'from', 'but',
  'if', 'all', 'any', 'many', 'much', 'more', 'most', 'very', 'just', 'now', 'today', 'tomorrow', 'yesterday',
  'please', 'thank', 'thanks', 'sorry', 'hello', 'goodbye', 'yes', 'yeah', 'okay',
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't", "can't", "won't", "couldn't",
  "shouldn't", "wouldn't", "haven't", "hasn't", "i'm", "i've", "i'll", "i'd", "it's", "that's", "there's",
  "what's", "he's", "she's", "we're", "they're", "you're", "we'll", "they'll", "you'll",
  'i', 'to', 'be', 'been', 'being', 'on', 'in', 'at', 'by', 'or', 'so', 'too', 'also', 'only', 'still',
  'already', 'never', 'always', 'often', 'sometimes', 'maybe', 'perhaps', 'because', 'before', 'after',
  'again', 'together', 'something', 'anything', 'nothing', 'everything', 'someone', 'anyone', 'everyone',
  'nobody', 'somebody', 'anybody', 'an', 'am', 'do', 'into', 'onto', 'about', 'over', 'under', 'between', 'during', 'through',
  'without', 'within', 'against', 'toward', 'towards', 'upon', 'while', 'until', 'unless', 'although',
  'though', 'whether', 'either', 'neither', 'each', 'every', 'both', 'few', 'several', 'other', 'another',
  'such', 'own', 'same', 'than', 'then', 'twice', 'ever', 'yet', 'ago', 'soon', 'later', 'early',
  'late', 'quickly', 'slowly', 'really', 'quite', 'rather', 'almost', 'enough', 'away', 'back', 'down',
  'out', 'off', 'up', 'like', 'want', 'wants', 'wanted', 'need', 'needs', 'needed', 'know', 'knows',
  'think', 'thinks', 'say', 'says', 'said', 'tell', 'told', 'give', 'gave', 'take', 'took', 'make', 'made',
  'came', 'going', 'get', 'got', 'see', 'saw', 'look', 'looks', 'put', 'let', "let's", 'try', 'help',
  'please', 'ok', 'mr', 'mrs', 'ms', 'dr', 'hello', 'hi', 'bye', 'wow',
  // Everyday content words that are not Spanish words (short exclamations and
  // Tatoeba one-word answers: "Good!", "Kill him!", "Police!", "Woof!"…).
  'him', 'kill', 'police', 'good', 'bad', 'stop', 'car', 'home', 'life', 'day', 'night',
  'love', 'eat', 'drink', 'sleep', 'run', 'next', 'ready', 'wait', 'find', 'play', 'work',
  'talk', 'speak', 'listen', 'hear', 'read', 'write', 'open', 'close', 'start', 'buy', 'sell',
  'pay', 'keep', 'hold', 'bring', 'send', 'use', 'ask', 'answer', 'call', 'move', 'watch',
  'follow', 'shower', 'wash', 'clean', 'cook', 'live', 'die', 'dead', 'hurt', 'sick', 'tired',
  'hungry', 'happy', 'sad', 'angry', 'afraid', 'scared', 'welcome', 'congratulations',
  'birthday', 'new', 'year', 'week', 'month', 'morning', 'afternoon', 'evening', 'food',
  'water', 'money', 'house', 'room', 'door', 'window', 'school', 'teacher', 'student',
  'friend', 'family', 'mother', 'father', 'brother', 'sister', 'daughter', 'wife',
  'husband', 'woman', 'boy', 'girl', 'child', 'dog', 'cat', 'fish', 'bird', 'tree', 'flower',
  'sun', 'moon', 'sky', 'road', 'street', 'city', 'country', 'world', 'time', 'hour', 'minute',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'correct', 'easy',
  'difficult', 'perfect', 'amazing', 'awesome', 'great', 'fine', 'sure', 'whatever', 'actually',
  'exactly', 'wrong', 'right', 'true', 'false', 'excuse', 'beautiful', 'pretty', 'big', 'small',
  'long', 'short', 'old', 'young', 'hot', 'cold', 'fast', 'slow', 'cheap', 'expensive', 'dirty',
  'strong', 'weak', 'quiet', 'loud', 'nice', 'fun', 'funny', 'boring', 'interesting', 'important',
  'different', 'free', 'busy', 'closed', 'alive',
]);

// Two-letter English words that are not Spanish words ("is", "it", "of", "to",
// "in", "on", "at", "by", "or", "if", "so", "up", "us", "we", "he"? no) are
// already in the set above. Tokens are matched case-insensitively on Latin
// words only, so Chinese punctuation and pinyin are ignored.
const WORD_RE = /[A-Za-zÀ-ÿ]+(?:'[A-Za-zÀ-ÿ]+)?/g;

/** Return the English trigger words found in `text` (empty array = not English). */
export function englishHits(text) {
  const words = String(text || '').toLowerCase().match(WORD_RE) || [];
  const hits = [];
  for (const w of words) if (ENGLISH_WORDS.has(w)) hits.push(w);
  return hits;
}

/** True when the sentence still looks like English. */
export function looksEnglish(text) {
  const hits = englishHits(text);
  // A single ambiguous hit is enough for this corpus: the sentences are short
  // and the list excludes words shared with Spanish.
  return hits.length >= 1;
}

export function findEnglish(shardsDir = ES) {
  const index = JSON.parse(fs.readFileSync(path.join(shardsDir, 'index.json'), 'utf8'));
  const bad = [];
  for (const s of index.shards) {
    const entries = JSON.parse(fs.readFileSync(path.join(shardsDir, s.file), 'utf8'));
    for (const e of entries) {
      const hits = englishHits(e.en);
      if (hits.length) bad.push({ id: e.id, zh: e.zh, pinyin: e.pinyin, en: e.en, hits });
    }
  }
  return bad;
}

/**
 * Dictionary example sentences (public/data/examples) whose Spanish field is
 * missing, identical to the English original, or still looks English. Same
 * detector, one entry per example, with the word it illustrates.
 *
 * @param {string} [dir] examples data dir (index.json + shards/)
 * @returns {Array<{id:number, word:string, zh:string, en:string, es?:string,
 *   reason:'missing'|'same-as-en'|'english', hits?:string[]}>}
 */
export function findExamplesWithoutSpanish(dir = EXAMPLES) {
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  const bad = [];
  for (const s of index.shardFiles) {
    const bucket = JSON.parse(fs.readFileSync(path.join(dir, s.file), 'utf8'));
    for (const [word, list] of Object.entries(bucket)) {
      for (const e of Array.isArray(list) ? list : []) {
        const es = typeof e.es === 'string' ? e.es.trim() : '';
        const en = typeof e.en === 'string' ? e.en.trim() : '';
        if (!es) { bad.push({ id: e.id, word, zh: e.zh, en, reason: 'missing' }); continue; }
        if (es === en) { bad.push({ id: e.id, word, zh: e.zh, en, es, reason: 'same-as-en' }); continue; }
        const hits = englishHits(es);
        if (hits.length) bad.push({ id: e.id, word, zh: e.zh, en, es, reason: 'english', hits });
      }
    }
  }
  return bad;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--examples')) {
    const bad = findExamplesWithoutSpanish();
    const byReason = {};
    for (const b of bad) byReason[b.reason] = (byReason[b.reason] || 0) + 1;
    if (process.argv.includes('--json')) console.log(JSON.stringify(bad, null, 2));
    else {
      console.log(`${bad.length} dictionary examples have no real Spanish translation`, byReason);
      for (const b of bad.slice(0, 50)) {
        console.log(b.id, b.word, b.zh, '=', b.es ?? b.en, `[${b.reason}${b.hits ? ':' + b.hits.join(',') : ''}]`);
      }
    }
    process.exitCode = bad.length ? 1 : 0;
  } else {
    const bad = findEnglish();
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(bad, null, 2));
    } else {
      console.log(`${bad.length} sentences look English`);
      for (const b of bad.slice(0, 50)) console.log(b.id, b.zh, '=', b.en, `[${b.hits.join(',')}]`);
    }
    process.exitCode = bad.length ? 1 : 0;
  }
}
