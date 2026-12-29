import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { speak, canSpeak, loadAudioIndex } from '../audio.js';
import { addToReview } from '../srs.js';
import storage from '../storage.js';
import { fetchData } from '../data-url.js';
import { ensureExamStyles } from './exam.js';
import { loadHskWords } from './hsk-data.js';
import { createPlacement, nextQuestion, recordAnswer, estimateLevel, recommendStart, normalizeHistory } from './placement-gen.js';

export const titleKey = 'placement.title';
export const appendHistory = (history, entry) => [...(Array.isArray(history) ? history : []), entry];
export const levelRows = (byLevel) => Object.entries(byLevel ?? {}).filter(([, bucket]) => bucket.total > 0);
const HISTORY_KEY = 'placement:history';
const levelLabel = (level) => level ? t('placement.level', { level }) : t('placement.pre');

async function loadData() {
  const [words, index, lessons] = await Promise.all([
    Promise.all([1, 2, 3, 4, 5, 6].map((level) => loadHskWords([level]))),
    fetchData('sentences/index.json'),
    Promise.all([1, 2, 3, 4].map((level) => fetchData(`lessons/hsk${level}/index.json`))),
    loadAudioIndex(),
  ]);
  const shards = await Promise.all(index.shards.map(({ file }) => fetchData(`sentences/${file}`)));
  return { hskByLevel: Object.fromEntries(words.map((list, i) => [i + 1, list])), sentences: shards.flat(), lessons: Object.fromEntries(lessons.map((data, i) => [`hsk${i + 1}`, data])) };
}

export async function render(container, ctx = {}) {
  ensureExamStyles(container.ownerDocument ?? document);
  const state = { phase: 'setup', answers: [], chosen: [], exam: null, result: null, data: null, history: [], loadError: false, startError: false, saveError: false, saving: false };
  let alive = true;
  const current = () => state.exam ? nextQuestion(state.exam, state.answers) : null;
  const historyView = () => h('p', { class: 'exam-hint', text: state.history.length ? t('placement.historyLine', { entries: state.history.map(({ date, level }) => `${new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(date))}: ${levelLabel(level)}`).join(' → ') }) : t('placement.noHistory') });
  function draw() {
    if (!alive) return;
    reset(container);
    const view = state.phase === 'question' ? questionView() : state.phase === 'result' ? resultView() : setupView();
    container.append(view);
    view.querySelector('[data-focus]')?.focus({ preventScroll: true });
  }
  function setupView() {
    return h('section', { class: 'card exam-setup' },
      h('h2', { tabindex: '-1', 'data-focus': '', text: t('placement.title') }),
      h('p', { text: t('placement.intro') }), historyView(),
      state.loadError ? h('p', { role: 'alert', text: t('placement.error') }) : null,
      state.startError ? h('p', { role: 'alert', text: t('placement.startError') }) : null,
      h('button', { type: 'button', class: 'btn primary', text: t('placement.start'), disabled: !state.data, onclick: start }));
  }
  function start() {
    try {
      state.exam = createPlacement({ ...state.data, seed: Date.now(), playable: canSpeak });
      state.answers = []; state.chosen = []; state.phase = 'question'; state.startError = false;
      draw();
    } catch { state.startError = true; draw(); }
  }
  async function answer(response) {
    const question = current();
    if (!question || state.saving) return;
    state.answers.push(recordAnswer(question, response));
    state.chosen = [];
    if (state.answers.length < state.exam.size) { draw(); return; }
    state.saving = true;
    state.result = estimateLevel(state.answers);
    state.recommendation = recommendStart(state.result, state.data.lessons);
    state.history = appendHistory(state.history, { date: new Date().toISOString(), level: state.result.level });
    try {
      await storage.set('progress', HISTORY_KEY, state.history);
      state.saveError = false;
    } catch {
      state.saveError = true;
    }
    state.phase = 'result'; state.saving = false;
    draw();
    // All-skipped is not an estimate: no points, no streak day (hallazgo 1).
    if (state.answers.some(({ outcome }) => outcome !== 'skip')) {
      window.dispatchEvent(new CustomEvent('chino:lesson_done', { detail: { lessonId: 'placement', practice: true, examLevel: state.result.level, total: state.answers.length } }));
    }
  }
  function questionView() {
    const q = current();
    const section = h('section', { class: 'card exam-question' },
      h('h2', { tabindex: '-1', 'data-focus': '', text: t('placement.progress', { current: state.answers.length + 1, total: state.exam.size }) }),
      h('p', { class: 'exam-hint', text: t(`placement.question.${q.type}`) }));
    if (q.type === 'listen') {
      // Only a defensive notice: the bank is built with playable words only.
      if (!canSpeak(q.audio)) section.append(h('p', { class: 'exam-notice', text: t('placement.noAudio') }));
      section.append(h('button', { type: 'button', class: 'btn', text: t('placement.play'), 'aria-label': t('placement.play'), onclick: () => speak(q.audio, { lang: 'zh-CN' }) }));
    } else section.append(h('p', { class: `exam-prompt${q.type === 'order' ? '' : ' hanzi'}`, text: q.prompt }));
    if (q.type === 'order') {
      const chosen = h('div', { class: 'exam-chosen', 'aria-label': t('placement.chosen') });
      state.chosen.forEach((token, i) => chosen.append(h('button', { type: 'button', class: 'btn exam-option', text: token, 'aria-label': t('placement.removeToken', { token }), onclick: () => { state.chosen.splice(i, 1); draw(); } })));
      section.append(chosen);
      const used = new Map();
      const grid = h('div', { class: 'exam-tokens' });
      q.options.forEach((token) => {
        const n = used.get(token) ?? 0; used.set(token, n + 1);
        grid.append(h('button', { type: 'button', class: 'btn exam-option', text: token, disabled: state.chosen.filter((x) => x === token).length > n, onclick: () => { state.chosen.push(token); draw(); } }));
      });
      section.append(grid, h('button', { type: 'button', class: 'btn primary', text: t('placement.check'), disabled: !state.chosen.length, onclick: () => answer([...state.chosen]) }));
    } else {
      const grid = h('div', { class: 'exam-options' });
      q.options.forEach((option) => grid.append(h('button', { type: 'button', class: 'btn option exam-option', text: option, onclick: () => answer(option) })));
      section.append(grid);
    }
    section.append(h('button', { type: 'button', class: 'btn exam-skip', text: t('placement.skip'), onclick: () => answer(null) }));
    return section;
  }
  function resultView() {
    const result = state.result, recommendation = state.recommendation;
    const section = h('section', { class: 'card exam-result' },
      h('h2', { tabindex: '-1', 'data-focus': '', text: t('placement.result') }),
      h('p', { class: 'exam-result-score', text: t('placement.estimated', { level: levelLabel(result.level) }) }),
      h('h3', { text: t('placement.byLevel') }));
    for (const [level, bucket] of levelRows(result.byLevel)) section.append(h('p', { text: t('placement.breakdown', { name: levelLabel(level), ...bucket }) }));
    section.append(h('h3', { text: t('placement.bySkill') }));
    for (const [skill, bucket] of Object.entries(result.bySkill)) section.append(h('p', { text: t('placement.breakdown', { name: t(`placement.skill.${skill}`), ...bucket }) }));
    const recommendationKey = !recommendation.lessonId ? 'placement.recommendNoLesson' : recommendation.level !== recommendation.targetLevel ? 'placement.recommendReview' : 'placement.recommend';
    section.append(h('p', { text: t(recommendationKey, { target: recommendation.targetLevel, level: recommendation.level, lesson: recommendation.lessonId }) }));
    if (recommendation.lessonId) section.append(h('button', { type: 'button', class: 'btn', text: t('placement.openLesson'), onclick: () => ctx.navigate?.(`learn/lessons/${recommendation.lessonId}?level=hsk${recommendation.level}`) }));
    section.append(h('h3', { text: t('placement.missed') }));
    if (!result.missedWords.length) section.append(h('p', { text: t('placement.noMissed') }));
    const list = h('ul', { class: 'exam-missed' });
    for (const word of result.missedWords) {
      const add = h('button', { type: 'button', class: 'btn', text: t('placement.add'), 'aria-label': t('placement.addWord', { word: word.hanzi }) });
      add.addEventListener('click', async () => { add.disabled = true; try { await addToReview({ ...word, source: 'placement' }); add.textContent = t('placement.added'); } catch { add.disabled = false; add.textContent = t('placement.retry'); } });
      list.append(h('li', {}, h('span', { text: `${word.hanzi} · ${word.pinyin} · ${word.english}` }), add));
    }
    section.append(list, historyView());
    if (state.saveError) section.append(h('p', { role: 'alert', text: t('placement.historyError') }));
    section.append(h('button', { type: 'button', class: 'btn primary', text: t('placement.again'), onclick: () => { state.phase = 'setup'; draw(); } }), h('button', { type: 'button', class: 'btn', text: t('placement.back'), onclick: () => ctx.navigate?.('learn') }));
    return section;
  }
  reset(container).append(h('p', { text: t('common.loading') }));
  try { [state.data, state.history] = await Promise.all([loadData(), storage.get('progress', HISTORY_KEY).then(normalizeHistory)]); } catch { state.loadError = true; }
  draw();
  container.placementApi = { state: () => ({ phase: state.phase, current: current(), result: state.result, count: state.answers.length }) };
  return () => { alive = false; };
}
