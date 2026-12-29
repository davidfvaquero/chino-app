/**
 * Home screen (`#/home`, default route): the lesson PATH (HSK1 → HSK4), the
 * next step, streak and daily goal.
 *
 * Pure helpers (tested without DOM): dayKey, dayNumber,
 * goalProgress, findNextLesson, chooseNextStep, buildPath, flattenPath,
 * nextLessonNode, continueTarget. Contract: titleKey + render(container, ctx).
 *
 * The path is built from the level indices only (public/data/lessons/<level>/
 * index.json, via src/learn/lessons.js) plus the saved `progress` records — the
 * 50 lesson files are never fetched. One node per lesson, a review checkpoint
 * every REVIEW_EVERY lessons, and a level header with the hanzi of the level on
 * the practice grid. The app is free: no lesson is locked, the first unfinished
 * one is the suggested `current` node.
 */
import { t } from '../i18n.js';
import { h, reset } from '../dom.js';
import { countDue } from '../srs.js';
import { hanziCell } from '../hanzi.js';
import { getDay } from '../stats.js';
import { getStats } from '../gamification.js';
import { getSettings, setSetting, DEFAULTS } from '../settings.js';
import { getHardWords } from '../hardwords.js';
import { exportAll, saveBackup, markBackupTaken, getLastBackupAt, backupReminder } from '../backup.js';
import { notice } from '../notice.js';
import { loadIndex as loadLessonIndex, getProgress } from '../learn/lessons.js';
import { localDayKey, localDayNumber } from '../day.js';
import storage from '../storage.js';

export const titleKey = 'screens.home.title';

/** Local 'YYYY-MM-DD' (same key format as src/stats.js). */
export const dayKey = localDayKey;

/** Whole local days since 1970-01-01 (stable across the local day). */
export const dayNumber = localDayNumber;

/** {done, goal, pct (0-100), reached} for the daily-goal bar. */
export function goalProgress(done, goal) {
  const d = Math.max(0, Number(done) || 0);
  const g = Math.max(1, Number(goal) || DEFAULTS.dailyGoal);
  return { done: d, goal: g, pct: Math.min(100, Math.round((d / g) * 100)), reached: d >= g };
}

/** Settings key: the Anki reminder card on Home was hidden with its X. */
export const ANKI_CARD_KEY = 'homeAnkiHidden';

/** Daily-goal choices offered on Home (same set src/settings.js validates). */
export const DAILY_GOAL_OPTIONS = [10, 20, 30, 50];

/** `<base>.one` / `<base>.other`: the app has no ICU plurals, just two strings. */
export function pluralKey(base, n) {
  return `${base}.${Number(n) === 1 ? 'one' : 'other'}`;
}

/** Fallback stats so Home still renders when gamification is unavailable. */
const EMPTY_STATS = Object.freeze({
  streak: 0,
  bestStreak: 0,
  points: 0,
  level: 1,
  todayDone: 0,
  streakAtRisk: false,
  nextLevel: { points: 0, needed: 100, pct: 0 },
});

/** First lesson of an index whose progress is not completed, or null. */
export async function findNextLesson(index, progressOf) {
  for (const lesson of index?.lessons ?? []) {
    const progress = await progressOf(lesson.id);
    if (!progress?.completed) return lesson;
  }
  return null;
}

/**
 * Pure decision: { kind: 'review'|'lesson'|'read'|'learn', path, ...detail }.
 * `lesson` / `reading` are index entries (or null), `due` a count.
 */
export function chooseNextStep({ due = 0, lesson = null, reading = null } = {}) {
  if (due > 0) return { kind: 'review', path: 'review', n: due };
  if (lesson) return { kind: 'lesson', path: `learn/lessons/${lesson.id}`, title: lesson.title ?? lesson.id };
  if (reading) return { kind: 'read', path: `read/${reading.id}`, title: reading.title ?? reading.id };
  return { kind: 'learn', path: 'learn' };
}

/* ------------------------------------------------------------------ path -- */

/** The levels of the path, in order. Each reads its own index.json. */
export const LEVEL_ORDER = ['hsk1', 'hsk2', 'hsk3', 'hsk4'];

/** Hanzi of each level, shown on the practice grid at the top of its block. */
export const LEVEL_GLYPHS = { hsk1: '一', hsk2: '二', hsk3: '三', hsk4: '四' };

/** A review checkpoint is inserted after this many lessons. */
export const REVIEW_EVERY = 3;

/** Route of a lesson node ('?level=' only when it is not the default level). */
export function lessonRoute(node) {
  const level = node?.level ?? 'hsk1';
  return `learn/lessons/${node.id}${level === 'hsk1' ? '' : `?level=${level}`}`;
}

/**
 * Pure: the path as level groups.
 * `levels` = [{ level, title, lessons: [{ id, title }] }]; `progressOf(id)`
 * returns a progress record or null (sync lookup). Each lesson becomes a node
 * with state 'done' | 'current' | 'open' (the first unfinished lesson — in level
 * order — is the single 'current'); a review node follows every REVIEW_EVERY.
 */
export function buildPath(levels, progressOf = () => null) {
  const groups = [];
  let currentTaken = false;
  for (const lv of levels ?? []) {
    const lessons = lv.lessons ?? [];
    const nodes = [];
    let done = 0;
    lessons.forEach((lesson, i) => {
      const completed = !!progressOf(lesson.id)?.completed;
      if (completed) done += 1;
      let state = 'open';
      if (completed) state = 'done';
      else if (!currentTaken) {
        state = 'current';
        currentTaken = true;
      }
      nodes.push({
        kind: 'lesson',
        level: lv.level,
        id: lesson.id,
        index: i + 1,
        title: lesson.title ?? lesson.id,
        state,
      });
      if ((i + 1) % REVIEW_EVERY === 0) nodes.push({ kind: 'review', level: lv.level, afterIndex: i + 1 });
    });
    groups.push({
      kind: 'level',
      level: lv.level,
      title: lv.title ?? lv.level,
      glyph: LEVEL_GLYPHS[lv.level] ?? '',
      total: lessons.length,
      done,
      nodes,
    });
  }
  return groups;
}

/** Every node of every level group, in reading order. */
export function flattenPath(groups) {
  return (groups ?? []).flatMap((group) => group.nodes ?? []);
}

/** The suggested lesson node (state 'current'), or null when every lesson is done. */
export function nextLessonNode(groups) {
  return flattenPath(groups).find((node) => node.kind === 'lesson' && node.state === 'current') ?? null;
}

/**
 * Index of the level group that holds the 'current' node (the one left open in
 * the path); falls back to the last level when everything is finished. The
 * other levels render folded, so their nodes are never built until opened.
 */
export function currentLevelIndex(groups) {
  const list = groups ?? [];
  const index = list.findIndex((group) => (group.nodes ?? []).some((node) => node.state === 'current'));
  if (index >= 0) return index;
  return Math.max(0, list.length - 1);
}

/**
 * Pure decision for the one big button: due cards → Review, else the current
 * lesson node, else the Learn menu (everything finished and nothing due).
 */
export function continueTarget({ due = 0, node = null } = {}) {
  if (due > 0) return { kind: 'review', path: 'review', n: due };
  if (node) return { kind: 'lesson', path: lessonRoute(node), title: node.title ?? node.id };
  return { kind: 'learn', path: 'learn' };
}

/* ----------------------------------------------------------------- style -- */

const STYLE_ID = 'home-path-style';

const CSS = `
.home-path { display: grid; gap: 1.25rem; }

.path-top { display: grid; gap: 0.5rem; }
.path-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1rem;
  margin: 0;
  color: var(--ink-soft);
  font-size: var(--fs-sm);
}

.path { display: grid; gap: 2rem; }

.path-level { display: grid; gap: 0.75rem; }
.path-level-head { display: flex; align-items: center; gap: 0.875rem; }
.path-level-labels { display: grid; gap: 0.15rem; min-width: 0; }
.home .path-level-title {
  margin: 0;
  font-size: var(--fs-lg);
  font-weight: 700;
  letter-spacing: -0.015em;
}
.path-level-progress { margin: 0; color: var(--ink-soft); font-size: var(--fs-sm); }

.path-nodes {
  position: relative;
  display: grid;
  gap: 1rem;
  margin: 0;
  padding: 0.5rem 0;
  list-style: none;
}
.path-nodes::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  border-left: 2px dashed var(--line);
  transform: translateX(-1px);
}
.path-row { position: relative; display: flex; justify-content: center; }

.path-node {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 3.5rem;
  min-height: 3.5rem;
  padding: 0;
  border: 1.5px solid var(--edge);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink);
  font: 600 var(--fs-md) / 1 var(--font-ui);
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 0.12s, border-color 0.12s, transform 0.08s;
}
.path-node:active { transform: scale(0.96); }
.path-node[data-state="done"] {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-fg);
}
.path-node[data-state="current"] {
  border-width: 3px;
  border-color: var(--accent);
  background: var(--accent-wash);
  font-weight: 700;
  animation: path-pulse 2s var(--ease) infinite;
}
.path-node-review {
  border-radius: var(--r-md);
  color: var(--accent);
  font-family: var(--font-hanzi);
  font-size: var(--fs-lg);
  width: auto;
  min-width: 3.5rem;
  min-height: 3.5rem;
  padding: 0.5rem 1rem;
  flex-direction: column;
  gap: 0.25rem;
}
.path-node-review-label {
  font-family: var(--font-ui);
  font-size: var(--fs-sm);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}
.path-node-mark { line-height: 1; }
.path-node-check { font-size: 1.3em; }

@keyframes path-pulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--accent-wash); }
  50% { box-shadow: 0 0 0 6px var(--accent-wash); }
}
@media (hover: hover) {
  .path-node:hover { background: var(--inset); }
  .path-node[data-state="done"]:hover { background: var(--accent); }
  .path-node[data-state="current"]:hover { background: var(--accent-wash); }
}
@media (prefers-reduced-motion: reduce) {
  .path-node[data-state="current"] { animation: none; }
}

.home-review { grid-template-columns: minmax(0, 1fr); }
.home-review .home-row { justify-self: stretch; }

/* «Escribe una palabra»: the field is the point, so keep it full width. */
.home-palabra { justify-items: stretch; }
.home-palabra .palabra-form { display: grid; gap: 0.5rem; }
.home-palabra h2, .home-palabra p { margin: 0; }

.path-level-fold > summary {
  cursor: pointer;
  list-style: none;
}
.path-level-fold > summary::-webkit-details-marker { display: none; }
.path-level-fold > summary .path-level-labels { flex: 1 1 auto; }
.path-level-fold > summary::after {
  content: "";
  width: 0.5rem;
  height: 0.5rem;
  margin-left: 0.25rem;
  border: solid var(--ink-soft);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
  transition: transform 0.12s;
}
.path-level-fold[open] > summary::after { transform: rotate(-135deg); }
.path-level-body { display: grid; gap: 0.75rem; padding-top: 0.75rem; }

.path-more { margin: 0; }
.path-more > summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
  font-weight: 600;
  cursor: pointer;
}
.path-more > summary::after {
  content: "";
  width: 0.5rem;
  height: 0.5rem;
  margin-left: auto;
  border: solid var(--ink-soft);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
  transition: transform 0.12s;
}
.path-more[open] > summary::after { transform: rotate(-135deg); }
.path-more-body { display: grid; gap: var(--gap); padding-top: var(--gap); }
`;

/** Inject the path layout CSS into <head> once. */
function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/* -------------------------------------------------------------- gathering -- */

const safe = (promise, fallback) => Promise.resolve(promise).catch(() => fallback);

/** Loads the four level indices (never the lesson files themselves). */
async function loadPathLevels() {
  const levels = [];
  for (const level of LEVEL_ORDER) {
    const index = await safe(loadLessonIndex(level), null);
    if (!index) continue;
    levels.push({
      level: index.level ?? level,
      title: index.title ?? level,
      lessons: (index.lessons ?? []).map((lesson) => ({ id: lesson.id, title: lesson.title ?? lesson.id })),
    });
  }
  return levels;
}

/** id -> progress record (or null), read once from the storage store. */
async function progressMapOf(levels) {
  const map = new Map();
  for (const level of levels) {
    for (const lesson of level.lessons) {
      map.set(lesson.id, await safe(getProgress(level.level, lesson.id), null));
    }
  }
  return map;
}

async function gather(now) {
  const levels = await loadPathLevels();
  const progress = await progressMapOf(levels);
  const groups = buildPath(levels, (id) => progress.get(id) ?? null);
  const [due, hard, day, stats, settings] = await Promise.all([
    safe(countDue(), 0),
    safe(getHardWords(), []),
    safe(getDay(dayKey(now)), { reviews: 0 }),
    safe(getStats(), EMPTY_STATS),
    safe(getSettings(), DEFAULTS),
  ]);
  // Only nag about backups once there is something to lose (points earned).
  const lastBackup = await safe(getLastBackupAt(), null);
  const ankiHidden = Boolean(await safe(storage.get('settings', ANKI_CARD_KEY), false));
  return {
    groups,
    due,
    ankiHidden,
    next: continueTarget({ due, node: nextLessonNode(groups) }),
    hard: hard.length,
    goal: goalProgress(day.reviews, settings.dailyGoal),
    dailyGoal: settings.dailyGoal,
    stats,
    backup: backupReminder(lastBackup, now.getTime(), { hasData: (stats.points ?? 0) > 0 }),
  };
}

/* --------------------------------------------------------------- rendering -- */

function continueLabel(next) {
  if (next.kind === 'review') return t('home.path.review', { n: next.n });
  if (next.kind === 'lesson') return t('home.path.continue');
  return t('home.next.learn');
}

/** Accessible name of a lesson node: "Lección 3, HSK 1, completada". */
function nodeLabel(node, levelTitle) {
  return t('home.path.nodeLabel', {
    n: node.index,
    level: levelTitle,
    state: t(`home.path.state.${node.state}`),
  });
}

function pathNode(node, levelTitle, go, due = 0) {
  if (node.kind === 'review') {
    const label = due > 0
      ? t('home.path.reviewNodeLabelWithCount', { n: due })
      : t('home.path.reviewNodeLabel');
    const aria = t('home.path.reviewNodeAria', { n: node.afterIndex, count: due });
    return h(
      'li',
      { class: 'path-row' },
      h(
        'button',
        {
          type: 'button',
          class: 'path-node path-node-review',
          'data-kind': 'review',
          'aria-label': aria,
          onclick: () => go('review'),
        },
        h('span', { class: 'path-node-mark', 'aria-hidden': 'true', lang: 'zh-Hans', text: '印' }),
        h('span', { class: 'path-node-review-label', text: label }),
      ),
    );
  }
  const done = node.state === 'done';
  return h(
    'li',
    { class: 'path-row' },
    h(
      'button',
      {
        type: 'button',
        class: 'path-node',
        'data-kind': 'lesson',
        'data-state': node.state,
        'data-lesson': node.id,
        'data-level': node.level,
        'aria-label': nodeLabel(node, levelTitle),
        onclick: () => go(lessonRoute(node)),
      },
      h('span', {
        class: `path-node-mark${done ? ' path-node-check' : ''}`,
        'aria-hidden': 'true',
        text: done ? '✓' : String(node.index),
      }),
    ),
  );
}

function levelSection(group, go, due) {
  return h(
    'section',
    { class: 'path-level' },
    h(
      'div',
      { class: 'path-level-head' },
      hanziCell(group.glyph, 'md'),
      h(
        'div',
        { class: 'path-level-labels' },
        h('h2', { class: 'path-level-title', text: group.title }),
        h('p', {
          class: 'path-level-progress',
          text: t('home.path.levelProgress', { done: group.done, total: group.total }),
        }),
      ),
    ),
    h('ul', { class: 'path-nodes' }, ...group.nodes.map((node) => pathNode(node, group.title, go, due))),
  );
}

/**
 * A non-current level: a <details> whose nodes are built lazily the first time
 * it is opened, so a path of dozens of nodes costs nothing until asked for.
 */
function foldedLevel(group, go, due) {
  const body = h('div', { class: 'path-level-body' });
  const details = h(
    'details',
    { class: 'path-level path-level-fold', 'data-level': group.level },
    h(
      'summary',
      { class: 'path-level-head' },
      hanziCell(group.glyph, 'md'),
      h(
        'div',
        { class: 'path-level-labels' },
        h('h2', { class: 'path-level-title', text: group.title }),
        h('p', {
          class: 'path-level-progress',
          text: t('home.path.levelProgress', { done: group.done, total: group.total }),
        }),
      ),
    ),
    body,
  );
  let built = false;
  details.addEventListener('toggle', () => {
    if (!details.open || built) return;
    built = true;
    body.append(h('ul', { class: 'path-nodes' }, ...group.nodes.map((node) => pathNode(node, group.title, go, due))));
  });
  return details;
}

/**
 * «Escribe una palabra»: the entry point to #/learn/palabra. A field, not a
 * daily pick: type anything and the screen breaks the word into hanzis.
 */
function palabraCard(go) {
  const input = h('input', {
    class: 'field',
    id: 'home-palabra-input',
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    'aria-label': t('palabra.inputLabel'),
    placeholder: t('palabra.placeholder'),
    'data-role': 'palabra-input',
  });
  const open = () => {
    const text = input.value.trim();
    go(`learn/palabra${text ? `?q=${encodeURIComponent(text)}` : ''}`);
  };
  return h(
    'section',
    { class: 'card home-palabra stack', 'data-role': 'palabra' },
    h('h2', { text: t('palabra.homeTitle') }),
    h('p', { class: 'home-muted', text: t('palabra.homeHint') }),
    h(
      'form',
      { class: 'palabra-form', onsubmit: (event) => { event.preventDefault(); open(); } },
      input,
      h('button', { type: 'submit', class: 'btn primary block', 'data-role': 'palabra-go', text: t('palabra.homeGo') }),
    ),
  );
}

function goalCard(goal, dailyGoal, onPick) {
  return h(
    'section',
    { class: 'home-goal', 'data-role': 'goal' },
    h('h2', { text: t('home.goal.title') }),
    h('p', { class: 'home-muted', 'data-role': 'goal-progress', text: t(goal.reached ? 'home.goal.reached' : 'home.goal.progress', { done: goal.done, goal: goal.goal }) }),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(goal.goal), 'aria-valuenow': String(Math.min(goal.done, goal.goal)) }, h('span', { style: `width:${goal.pct}%` })),
    h(
      'div',
      { class: 'cluster home-goal-options' },
      ...DAILY_GOAL_OPTIONS.map((count) =>
        h('button', {
          type: 'button',
          class: 'chip',
          'data-goal': String(count),
          'aria-pressed': String(count === dailyGoal),
          'aria-label': t('home.goal.set', { count }),
          text: String(count),
          onclick: () => onPick(count),
        }),
      ),
    ),
  );
}

function levelCard(stats) {
  const next = stats.nextLevel ?? { points: 0, needed: 100, pct: 0 };
  return h(
    'section',
    { class: 'card home-level', 'data-role': 'level' },
    h('h2', { text: t('home.level.title') }),
    h('p', { class: 'home-muted', 'data-role': 'level-current', text: t('home.level.current', { level: stats.level ?? 1, points: stats.points ?? 0 }) }),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(next.pct) }, h('span', { style: `width:${next.pct}%` })),
    h('p', { class: 'home-muted', 'data-role': 'level-next', text: t(pluralKey('home.level.toNext', next.needed), { points: next.points, needed: next.needed }) }),
  );
}

/**
 * Two guided paths used to compete (REVIEW-app-chino §2.4): the lesson path
 * below is the only one. The 30-day plan route redirects to Home (learn.js).
 */

/**
 * Review card: how many cards are due and a shortcut to #/review, or a calm
 * "all caught up" line. Sits right under the top button so it is never buried
 * behind the path.
 */
function reviewCard(due, go) {
  const pending = due > 0;
  return h(
    'section',
    { class: 'card home-review', 'data-role': 'review' },
    h('h2', { text: t('home.review.title') }),
    h('p', {
      class: 'home-muted',
      'data-role': 'review-status',
      text: pending ? t('home.review.due', { n: due }) : t('home.review.done'),
    }),
    pending
      ? h(
          'div',
          { class: 'home-row' },
          h('button', {
            type: 'button',
            class: 'btn primary',
            'data-role': 'review-go',
            text: t('home.review.go'),
            onclick: () => go('review'),
          }),
        )
      : null,
  );
}

/**
 * One-tap backup reminder (docs/REVIEW-app-chino.md C2): shown on Home when the
 * last copy is older than BACKUP_REMINDER_DAYS or was never made. The button
 * shares the file through the Web Share sheet when the device has one and
 * downloads it otherwise, then the card goes away (the date moved forward).
 */
function backupCard(backup, container, ctx) {
  const save = h('button', {
    type: 'button',
    class: 'btn primary block',
    'data-role': 'backup-save',
    text: t('home.backup.action'),
    onclick: async () => {
      save.disabled = true;
      try {
        const data = await exportAll();
        await saveBackup(data, {
          filename: t('backupScreen.export.filename', { date: localDayKey(data.exportedAt) }),
        });
        await markBackupTaken(data.exportedAt);
        notice('home.backup.success');
        await render(container, ctx);
      } catch (err) {
        if (err?.name === 'AbortError') {
          save.disabled = false; // share sheet closed on purpose: keep the reminder
          return;
        }
        console.error('home: backup failed', err);
        notice('home.backup.error');
        save.disabled = false;
      }
    },
  });
  return h(
    'section',
    { class: 'card home-backup', 'data-role': 'backup' },
    h('h2', { text: t('home.backup.title') }),
    h('p', {
      class: 'home-muted',
      'data-role': 'backup-status',
      text: backup.days === null
        ? t('home.backup.never')
        : t(pluralKey('home.backup.days', backup.days), { n: backup.days }),
    }),
    h('p', { class: 'home-muted', text: t('home.backup.hint') }),
    h('div', { class: 'home-row' }, save),
  );
}

/**
 * «Importa tus mazos de Anki»: importing decks used to live only under
 * Más › Anki, where nobody found it. A small card on Home, with an X that
 * remembers the choice (settings.homeAnkiHidden), puts it one tap away.
 */
function ankiCard(container, ctx, go) {
  const hide = h('button', {
    type: 'button',
    class: 'btn ghost sm home-anki-hide',
    style: 'margin-left:auto;flex:0 0 44px;min-width:44px;padding:0',
    'data-role': 'anki-hide',
    'aria-label': t('home.anki.hide'),
    text: '×',
    onclick: async () => {
      hide.disabled = true;
      try {
        await storage.set('settings', ANKI_CARD_KEY, true);
      } catch (err) {
        console.error('home: could not remember the hidden Anki card', err);
      }
      await render(container, ctx);
    },
  });
  return h(
    'section',
    { class: 'card home-anki', 'data-role': 'anki' },
    h('div', { class: 'home-row' }, h('h2', { text: t('home.anki.title') }), hide),
    h('p', { class: 'home-muted', text: t('home.anki.body') }),
    h('div', { class: 'home-row' },
      h('button', {
        type: 'button',
        class: 'btn',
        'data-role': 'anki-go',
        text: t('home.anki.action'),
        onclick: () => go('extras/anki'),
      })),
  );
}

export async function render(container, ctx = {}) {
  const go = (path) => (typeof ctx.navigate === 'function' ? ctx.navigate(path) : (location.hash = `#/${path}`));
  reset(container).append(h('p', { class: 'home-muted', text: t('common.loading') }));
  const now = new Date();
  let state;
  try {
    state = await gather(now);
  } catch (err) {
    console.error('home screen', err);
    reset(container).append(h('p', { class: 'home-muted', text: t('home.error') }));
    return;
  }

  ensureStyles(document);
  const { groups, due, next, hard, goal, stats, dailyGoal, backup, ankiHidden } = state;
  const streak = stats.streak ?? 0;

  const top = h(
    'section',
    { class: 'path-top' },
    // The task's step 10: one big button that runs today's session (review,
    // five new words, one dialogue) in a single chained screen.
    h('button', {
      type: 'button',
      class: 'btn primary lg block session-continue',
      'data-action': 'session',
      text: t('home.session.go'),
      onclick: () => go('learn/session'),
    }),
    h('p', { class: 'path-meta', 'data-role': 'session-hint', text: t('home.session.hint') }),
    h('button', {
      type: 'button',
      class: 'btn block path-continue',
      'data-action': 'continue',
      text: continueLabel(next),
      onclick: () => go(next.path),
    }),
    h('button', { type: 'button', class: 'btn block', 'data-role': 'placement-go', text: t('placement.title'), onclick: () => go('learn/placement') }),
    h(
      'p',
      { class: 'path-meta' },
      h('span', { class: 'path-meta-streak', text: t(pluralKey('home.path.streak', streak), { n: streak }) }),
      h('span', {
        class: 'path-meta-goal',
        text: t(goal.reached ? 'home.goal.reached' : 'home.goal.progress', { done: goal.done, goal: goal.goal }),
      }),
    ),
    stats.streakAtRisk
      ? h('p', { class: 'path-meta', text: t(pluralKey('home.streak.risk', streak), { n: streak }) })
      : null,
  );

  const openIndex = currentLevelIndex(groups);
  const path = h(
    'nav',
    { class: 'path', 'aria-label': t('home.path.label') },
    ...groups.map((group, i) => (i === openIndex ? levelSection(group, go, due) : foldedLevel(group, go, due))),
  );

  const onPick = async (count) => {
    await setSetting('dailyGoal', count);
    render(container, ctx);
  };

  // Goal options, level progress and hard words are options, not the path: they
  // fold behind one disclosure, so the path stays the hero and nothing is lost.
  const more = h(
    'details',
    { class: 'path-more' },
    h('summary', { text: t('home.path.more') }),
    h(
      'div',
      { class: 'path-more-body' },
      hard > 0
        ? h('button', { type: 'button', class: 'btn block', text: t('home.hard', { n: hard }), onclick: () => go('learn/hardwords') })
        : null,
      goalCard(goal, dailyGoal, onPick),
      levelCard(stats),
    ),
  );

  // Order matters: review and «Escribe una palabra» come before the path, so
  // they are visible without scrolling past dozens of lesson nodes.
  reset(container).append(
    h(
      'div',
      { class: 'home home-path' },
      top,
      reviewCard(due, go),
      ankiHidden ? null : ankiCard(container, ctx, go),
      backup.due ? backupCard(backup, container, ctx) : null,
      palabraCard(go),
      path,
      more,
    ),
  );
  // Land at the top of the page: the current node is never scrolled into view
  // (the current level is already the open one, its nodes rendered in place).
  container.focus({ preventScroll: true });
}
