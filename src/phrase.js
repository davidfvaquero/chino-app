/**
 * phrase.js — sentence mining, Refold style (REVIEW-app-chino §7, step 11).
 *
 * One control shared by Leer, Diálogos and the dictionary examples:
 *
 *   phraseSaveControl({ hanzi, pinyin, translation }, { source, sourceDetail })
 *
 * Pressing it saves the sentence as a phrase card in the review deck (hanzi +
 * pinyin + translation + audio, via src/audio.js at review time). The daily cap
 * (10 new sentences) lives in src/srs.js `addPhrase`/`countPhrasesToday`.
 *
 * After saving, the sentence is split into words and offered as chips: tapping
 * the one word you did not know (i+1) adds that word to the review deck too.
 */
import { t, getLocale } from './i18n.js';
import { h } from './dom.js';
import * as dictionary from './dictionary.js';
import { addPhrase, addToReview, MAX_NEW_PHRASES_PER_DAY } from './srs.js';
import { reviewEntryFrom } from './reading/model.js';

const STYLE_ID = 'phrase-save-style';
const CSS = `
.phrase-save { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.phrase-save .phrase-words { display: flex; flex-wrap: wrap; gap: 0.35rem; width: 100%; }
.phrase-save .phrase-words .chip { min-height: 44px; }
.phrase-save .phrase-words .chip[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
`;

function ensureStyles(doc = globalThis.document) {
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

const asDefs = (value) =>
  (Array.isArray(value) ? value : [value]).map((v) => String(v ?? '').trim()).filter(Boolean);

/**
 * True when a Tatoeba-style example carries a real Spanish translation: the
 * `es` field exists, is not blank, and is not just a copy of the English
 * original. The Spanish UI must not pass English off as Spanish (REVIEW §5),
 * so the dictionary marks these and hides «Guardar frase».
 */
export function hasSpanishTranslation(sentence) {
  const s = sentence ?? {};
  const es = typeof s.es === 'string' ? s.es.trim() : '';
  if (!es) return false;
  const en = typeof s.en === 'string' ? s.en.trim() : '';
  return es !== en;
}

/** Entry shape `srs.addPhrase()` expects. `translation` = es/en gloss(es). */
export function phraseEntry({ hanzi, pinyin = '', translation = [], source = 'reading', sourceDetail = null, unknownWord = null } = {}) {
  const defs = asDefs(translation);
  return {
    hanzi: String(hanzi ?? ''),
    pinyin: String(pinyin ?? ''),
    english: defs,
    meaningEs: defs,
    source,
    sourceDetail,
    unknownWord,
  };
}

/** The sentence's words, in reading order, without duplicates or punctuation. */
export async function unknownWordCandidates(hanzi, { segmentFn = dictionary.segment } = {}) {
  const parts = await segmentFn(String(hanzi ?? ''));
  const seen = new Set();
  const words = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    const text = String(part);
    if (!/[\u3400-\u9fff]/.test(text) || seen.has(text)) continue;
    seen.add(text);
    words.push(text);
  }
  return words;
}

/**
 * The «Guardar frase» control. Idempotent (the deck dedupes), capped per day,
 * and after saving it reveals the sentence's words so the unknown one can be
 * tapped into the review deck as a word card.
 */
export function phraseSaveControl(line = {}, { source = 'reading', sourceDetail = null } = {}) {
  ensureStyles();
  const hanzi = String(line.hanzi ?? '');
  const pinyin = String(line.pinyin ?? '');
  const translation = asDefs(line.translation ?? line.english ?? []);

  // Safety net for a line with no Spanish translation: never save a card whose
  // "Spanish" side is the English original, and say why on screen.
  if (getLocale() === 'es' && !translation.length) {
    return h('div', { class: 'phrase-save' }, h('p', { class: 'hint phrase-no-es', text: t('phrase.englishOnly') }));
  }

  const status = h('p', { class: 'hint phrase-status', hidden: true });
  const words = h('div', { class: 'phrase-words', hidden: true });
  const say = (key, params) => {
    status.textContent = t(key, params);
    status.hidden = false;
  };

  const button = h('button', {
    type: 'button',
    class: 'btn ghost sm',
    'data-action': 'save-phrase',
    text: t('phrase.save'),
    'aria-label': t('phrase.saveFor', { hanzi }),
    onclick: async (event) => {
      const self = event.currentTarget;
      self.disabled = true;
      try {
        const result = await addPhrase(phraseEntry({ hanzi, pinyin, translation, source, sourceDetail }));
        if (result.limited) {
          self.disabled = false;
          say('phrase.limit', { max: MAX_NEW_PHRASES_PER_DAY });
          return;
        }
        self.textContent = t(result.created ? 'phrase.saved' : 'phrase.alreadySaved');
        showWords();
      } catch (err) {
        console.error('phrase: cannot save the sentence', err);
        self.disabled = false;
        say('phrase.error');
      }
    },
  });

  const addWord = async (chip, word) => {
    chip.disabled = true;
    try {
      const entry = await dictionary.lookup(word, { spanish: getLocale() === 'es' });
      const result = await addToReview(entry ? reviewEntryFrom(entry, source) : { hanzi: word, source });
      chip.setAttribute('aria-pressed', 'true');
      chip.textContent = `${word} ✓`;
      say(result.created ? 'phrase.wordAdded' : 'phrase.wordAlreadyAdded', { word });
    } catch (err) {
      console.error('phrase: cannot add the word', err);
      chip.disabled = false;
      say('phrase.error');
    }
  };

  async function showWords() {
    const candidates = await unknownWordCandidates(hanzi);
    if (!candidates.length) return;
    words.replaceChildren(
      h('p', { class: 'hint', text: t('phrase.unknownWord') }),
      ...candidates.map((word) => {
        const chip = h('button', {
          type: 'button',
          class: 'chip',
          lang: 'zh-Hans',
          'data-word': word,
          'aria-pressed': 'false',
          text: word,
        });
        chip.addEventListener('click', () => addWord(chip, word));
        return chip;
      }),
    );
    words.hidden = false;
  }

  return h('div', { class: 'phrase-save' }, button, status, words);
}
