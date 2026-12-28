import { modeFeedback, resolveLevel, selectHanzi, validateStroke } from './hanzi-dia-logic.js';
import { loadStrokeIndex } from './strokes-data.js';
import { fetchData } from '../data-url.js';
import { getSettings } from '../settings.js';
import storage from '../storage.js';
import { h } from '../dom.js';
import { hanziCell } from '../hanzi.js';
import { href } from '../router.js';
import { t } from '../i18n.js';
import { localDayNumber } from '../day.js';

const LEVEL_KEY = 'hanziDia:level';
const HISTORY_KEY = 'hanziDia:alternates';

export async function getPracticeLevel() {
  const [chosen, settings] = await Promise.all([storage.get('settings', LEVEL_KEY), getSettings()]);
  return resolveLevel(chosen ?? settings.readingLevel);
}

export const savePracticeLevel = (level) => storage.set('settings', LEVEL_KEY, level);

export async function loadPractice({ level, alternate = false, date = new Date() }) {
  const path = `hsk/${level}.json`;
  const [data, strokeIndex, stored] = await Promise.all([
    fetchData(path), loadStrokeIndex(), storage.get('progress', HISTORY_KEY),
  ]);
  const day = localDayNumber(date);
  const history = (Array.isArray(stored) ? stored : []).filter((item) => item?.day >= day - 29 && item.day <= day);
  const words = data.items ?? [];
  const entry = selectHanzi({ level, alternate, date, words, strokeIndex, history });
  return { entry, words, path, saveAlternate: () => storage.set('progress', HISTORY_KEY, [...history, { day, hanzi: entry.hanzi }]) };
}

export function hanziHomeCard(now) {
  const character = h('span', { class: 'cluster' });
  const card = h('section', { class: 'card stack', 'data-role': 'hanzi-dia' },
    h('h2', { text: t('hanziDia.title') }), character,
    h('a', { class: 'btn', href: href('learn/hanzi-del-dia'), text: t('hanziDia.homeOpen') }));
  getPracticeLevel().then((level) => loadPractice({ level, date: now })).then(({ entry }) => {
    if (entry) character.replaceChildren(hanziCell(entry.hanzi, 'sm'), h('span', { class: 'pinyin', text: entry.pinyin }));
  }).catch(() => {}); // Keep the link available if the local data is not cached yet.
  return card;
}

// Solo keeps ink ungraded until the full attempt. Match each stroke only
// against the median in its position, never against a reordered set.
export function gradeAttempt(attempt, medians) {
  const errors = medians.filter((median, index) => !validateStroke(attempt[index], median).ok).length;
  return { errors, score: modeFeedback('solo', { totalStrokes: medians.length, errors }).score };
}
