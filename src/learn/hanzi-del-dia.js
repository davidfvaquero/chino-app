import { h } from '../dom.js';
import { getLocale, t } from '../i18n.js';
import { hanziCell, zhText } from '../hanzi.js';
import { lookup, search } from '../dictionary.js';
import { hasLocalizedData } from '../data-url.js';
import { speak } from '../audio.js';
import storage from '../storage.js';
import { localDayNumber } from '../day.js';
import { addToReview } from '../srs.js';
import { collectPoint, canvasInk } from '../extras/draw.js';
import { loadStrokes, OUTLINE_FLIP, VIEW_BOX_SIZE as SIZE } from './strokes-data.js';
import { createStrokeAnimation, svgEl } from './strokes-svg.js';
import { medianToPath, resamplePolyline } from './strokes-geometry.js';
import { modeFeedback, screenData, validateStroke, writingStreak } from './hanzi-dia-logic.js';
import { getPracticeLevel, gradeAttempt, loadPractice, savePracticeLevel } from './hanzi-dia-practice.js';
import { ensureDailyHanziStyles } from './hanzi-dia.css.js';

export const titleKey = 'hanziDia.title';
const STREAK_KEY = 'hanziDia:writingStreak';
const MODES = ['guided', 'hint', 'solo'];
const HINT_DELAY = 5000;
const label = (key, params) => t(`hanziDia.${key}`, params);

function button(key, onclick, style = '') {
  return h('button', { type: 'button', class: `btn ${style}`, text: label(key), onclick });
}

function outline(path, className) {
  return svgEl('path', { d: path, transform: OUTLINE_FLIP, class: className });
}

function arrow(median) {
  const [start, , , end] = resamplePolyline(median, 12);
  if (!end) return null;
  const [x, y] = end;
  const angle = Math.atan2(y - start[1], x - start[0]);
  return svgEl('g', { class: 'hanzi-dia-arrow' },
    svgEl('circle', { cx: start[0], cy: start[1], r: 14 }),
    svgEl('path', { d: medianToPath([start, end]) }),
    svgEl('path', { d: 'M 0 0 L -32 -23 L -32 23 Z', transform: `translate(${x} ${y}) rotate(${angle * 180 / Math.PI})` }));
}

async function getDetails(entry, words, path) {
  const spanish = getLocale() === 'es';
  const [dict, localized] = await Promise.all([
    lookup(entry.hanzi, { spanish }).catch(() => null),
    spanish ? hasLocalizedData(path).catch(() => false) : false,
  ]);
  // HSK translations live in the same field as the original and match the HSK reading.
  const data = screenData(entry, localized ? { defsEs: [entry.english] } : dict, words);
  if (data.examples.length < 2) {
    const matches = await search(entry.hanzi, { limit: 100 }).catch(() => []);
    const local = new Set(data.examples.map((word) => word.hanzi));
    data.examples = screenData(entry, dict, [...words, ...matches.filter((word) => !local.has(word.simp))]).examples;
  }
  const english = localized ? dict?.defs ?? [] : entry.english || dict?.defs;
  return { ...data, english, meaning: (spanish ? data.meaningEs : entry.english) || label('noMeaning') };
}

export function render(container) {
  ensureDailyHanziStyles(container.ownerDocument);
  let disposed = false;
  let busy = false;
  let level = 1;
  let data;
  let set;
  let animation;
  let audio;
  let hintTimer;
  let hint = false;
  let failures = 0;
  let strokes = [];
  let pointer = null;
  let live = null;
  let complete = false;
  let soloScore = null;
  let reviewSaved = false;
  let reviewPending = false;
  let completionRecorded = false;
  let mode = 'guided';

  const canvas = h('canvas', { width: SIZE, height: SIZE, tabindex: '0', role: 'application', 'aria-describedby': 'hanzi-dia-help' });
  const ink = canvas.getContext('2d');
  const guide = svgEl('g', { class: 'hanzi-dia-guide' });
  const accepted = svgEl('g');
  const diagrams = svgEl('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, 'aria-hidden': 'true' }, accepted, guide);
  const board = h('div', { class: 'hz-cell hanzi-dia-board' }, diagrams, canvas);
  const info = h('div', { class: 'hanzi-dia-info' });
  const examples = h('section', { class: 'hanzi-dia-examples' });
  const message = h('p', { class: 'hanzi-dia-status', role: 'status' });
  const status = (key, params) => { message.textContent = key ? label(key, params) : ''; };
  const help = h('p', { class: 'muted', id: 'hanzi-dia-help' });
  const streak = h('p', { class: 'muted' });
  const another = button('another', () => load({ alternate: Boolean(set) }));
  const audioButton = button('audio', async () => {
    const requested = data;
    if (!(await speak(requested.audio))?.ok && data === requested) status('audioUnavailable');
  }, 'sm');
  const levelSelect = h('select', { class: 'field', id: 'hanzi-dia-level', onchange: () => load({ choose: Number(levelSelect.value) }) },
    ...Array.from({ length: 6 }, (_, index) => h('option', { value: index + 1, text: label('hsk', { level: index + 1 }) })));
  const modeSelect = h('select', { class: 'field', id: 'hanzi-dia-mode', onchange: () => { mode = modeSelect.value; resetAttempt(); } },
    ...MODES.map((value) => h('option', { value, text: label(value) })));
  const watch = button('watch', () => animation.state() === 'playing' ? stopAnimation() : playAnimation());
  const clear = button('clear', resetAttempt);
  const review = button('add', async () => {
    if (busy || reviewSaved || reviewPending) return;
    const current = data;
    reviewPending = true;
    syncReview();
    try {
      await addToReview({ hanzi: current.hanzi, pinyin: current.pinyin, english: current.english, meaningEs: current.meaningEs, source: 'hanzi-del-dia' });
      if (current === data) reviewSaved = true;
    } catch {
      if (current === data) status('addError');
    } finally {
      if (current === data) { reviewPending = false; syncReview(); }
    }
  }, 'primary');
  const lesson = h('section', { class: 'card stack', hidden: true },
    h('div', { class: 'hanzi-dia-intro' }, info, audioButton),
    h('label', { for: 'hanzi-dia-mode', text: label('mode') }, modeSelect),
    help, board, h('div', { class: 'cluster' }, watch, clear), review, examples);
  container.replaceChildren(h('section', { class: 'hanzi-dia stack', 'aria-labelledby': 'hanzi-dia-title' },
    h('h2', { id: 'hanzi-dia-title', text: t(titleKey) }),
    h('div', { class: 'hanzi-dia-controls' }, h('label', { for: 'hanzi-dia-level', text: label('level') }, levelSelect), another),
    streak, message, lesson));

  function syncReview() {
    review.hidden = !complete;
    review.setAttribute('aria-disabled', String(busy || reviewSaved || reviewPending));
    review.textContent = label(reviewSaved ? 'added' : 'add');
  }

  function showStreak(value, now = new Date()) {
    const days = value?.lastDay >= localDayNumber(now) - 1 ? value.streak : 0;
    streak.textContent = label(days === 1 ? 'streakOne' : 'streakMany', { days });
  }

  function drawInk() {
    if (!ink) return;
    ink.clearRect(0, 0, SIZE, SIZE);
    const paths = mode === 'solo' && !complete ? [...strokes, live] : [live];
    ink.strokeStyle = canvasInk(getComputedStyle(canvas).color) ?? 'CanvasText';
    ink.lineWidth = 24;
    ink.lineCap = ink.lineJoin = 'round';
    for (const points of paths) if (points?.length > 1) ink.stroke(new Path2D(medianToPath(points)));
  }

  function drawGuide() {
    const index = strokes.length;
    guide.replaceChildren();
    if (hint && !complete && set.strokes[index]) guide.append(outline(set.strokes[index], 'hanzi-dia-next'), arrow(set.medians[index]));
  }

  function sayProgress() {
    const params = { current: Math.min(strokes.length + 1, set.strokes.length), total: set.strokes.length };
    if (complete) status('done');
    else if (soloScore != null) status('score', { score: soloScore });
    else status('progress', params);
  }

  function startHintTimer() {
    clearTimeout(hintTimer);
    hint = modeFeedback(mode).showHint;
    drawGuide();
    if (mode === 'hint') hintTimer = setTimeout(() => {
      hint = modeFeedback(mode, { elapsedMs: HINT_DELAY }).showHint;
      drawGuide();
      if (!busy && animation.state() !== 'playing') status('hintShown');
    }, HINT_DELAY);
  }

  function cancelPointer() {
    if (pointer != null && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    pointer = live = null;
  }

  function stopAnimation() {
    animation?.stop();
    animation?.svg.setAttribute('display', 'none');
    diagrams.removeAttribute('display');
    canvas.style.visibility = '';
    watch.textContent = label('watch');
    sayProgress();
  }

  function playAnimation() {
    cancelPointer();
    drawInk();
    animation.svg.removeAttribute('display');
    diagrams.setAttribute('display', 'none');
    canvas.style.visibility = 'hidden';
    watch.textContent = label('stopWatch');
    animation.play();
  }

  function resetAttempt() {
    cancelPointer();
    strokes = [];
    complete = false;
    soloScore = null;
    failures = 0;
    stopAnimation();
    accepted.replaceChildren();
    help.textContent = `${label(`${mode}Help`)} ${label('keyboardHelp')}`;
    drawInk();
    sayProgress();
    startHintTimer();
    syncReview();
  }

  function tick() {
    if (!globalThis.AudioContext) return;
    try {
      audio ??= new AudioContext();
      if (audio.state === 'suspended') audio.resume().catch(() => {});
      const now = audio.currentTime;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.frequency.value = 620;
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.05);
    } catch { /* Audio feedback is optional. */ }
  }

  async function recordCompletion() {
    if (completionRecorded) return;
    completionRecorded = true;
    // Writing practice follows strokes.js, not the lesson/quiz point event.
    window.dispatchEvent(new CustomEvent('chino:stroke_done', {
      detail: { character: data.hanzi, strokes: set.strokes.length, mode, source: 'hanzi-del-dia' },
    }));
    const now = new Date();
    try {
      const previous = await storage.get('gamification', STREAK_KEY);
      const value = writingStreak(previous, now);
      await storage.set('gamification', STREAK_KEY, value);
      if (!disposed) showStreak(value, now);
    } catch { /* Practice is still complete if persistence is unavailable. */ }
  }

  function finish() {
    clearTimeout(hintTimer);
    complete = true;
    accepted.replaceChildren(...set.strokes.map((path) => outline(path, 'hanzi-dia-accepted')));
    drawGuide();
    drawInk();
    syncReview();
    recordCompletion();
    playAnimation();
  }

  function point(event) {
    const { x, y } = collectPoint(event, canvas);
    return [x * SIZE / canvas.clientWidth, y * SIZE / canvas.clientHeight];
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (busy || soloScore != null || complete || pointer != null || event.button !== 0 || !event.isPrimary) return;
    if (animation.state() === 'done') stopAnimation();
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    live = [point(event)];
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointer) return;
    const samples = event.getCoalescedEvents?.();
    live.push(...(samples?.length ? samples : [event]).map(point));
    drawInk();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(type, (event) => {
    if (event.pointerId !== pointer) return;
    cancelPointer();
    drawInk();
  });
  function submitStroke(attempt) {
    const index = strokes.length;
    if (mode === 'solo') {
      strokes.push(attempt);
      if (strokes.length < set.strokes.length) { drawInk(); sayProgress(); return; }
      const { errors, score } = gradeAttempt(strokes, set.medians);
      if (!errors) { tick(); finish(); }
      else { soloScore = score; navigator.vibrate?.(35); drawInk(); sayProgress(); }
      return;
    }
    const result = validateStroke(attempt, set.medians[index]);
    if (!result.ok) {
      failures++;
      hint ||= modeFeedback(mode, { failures }).showHint;
      if (hint) clearTimeout(hintTimer);
      drawGuide();
      drawInk();
      navigator.vibrate?.(35);
      status(result.reason === 'reversed' ? 'retryDirection' : 'retryStroke');
      return;
    }
    strokes.push(attempt);
    tick();
    if (strokes.length === set.strokes.length) { finish(); return; }
    accepted.append(outline(set.strokes[index], 'hanzi-dia-accepted'));
    failures = 0;
    drawInk();
    sayProgress();
    startHintTimer();
  }

  canvas.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pointer) return;
    const attempt = [...live, point(event)];
    cancelPointer();
    submitStroke(attempt);
  });
  // Keyboard alternative: Enter/Space accepts the current guided stroke as drawn.
  canvas.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (busy || soloScore != null || complete) return;
    if (animation.state() === 'done') stopAnimation();
    submitStroke(set.medians[strokes.length].map(([x, y]) => [x, y]));
  });

  async function load({ alternate = false, choose = level } = {}) {
    if (busy || disposed) return;
    busy = true;
    another.disabled = levelSelect.disabled = modeSelect.disabled = watch.disabled = clear.disabled = true;
    syncReview();
    status();
    message.textContent = t('common.loading');
    try {
      const practice = await loadPractice({ level: choose, alternate });
      if (!practice.entry && alternate) { status('noAlternate'); return; }
      if (!practice.entry) throw new Error('No daily character');
      const [nextSet, nextData] = await Promise.all([
        loadStrokes(practice.entry.hanzi), getDetails(practice.entry, practice.words, practice.path),
      ]);
      if (!nextSet) throw new Error('No strokes');
      if (disposed) return;
      if (alternate) await practice.saveAlternate();
      if (choose !== level) await savePracticeLevel(choose);
      if (disposed) return;
      level = choose;
      data = nextData;
      set = nextSet;
      reviewSaved = reviewPending = completionRecorded = false;
      animation?.stop();
      animation?.svg.remove();
      let announced = -1;
      animation = createStrokeAnimation(set, {
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        onState: ({ state, index }) => {
          if (state === 'playing' && index !== announced) {
            announced = index;
            status('watching', { current: index + 1, total: set.strokes.length });
          } else if (state === 'done') {
            announced = -1;
            if (complete || soloScore != null) { stopAnimation(); return; }
            watch.textContent = label('watch');
            // Leave a completed reference visible until drawing or resetting.
            canvas.style.visibility = '';
            status('watched');
          }
        },
      });
      animation.svg.classList.add('hanzi-dia-animation');
      board.append(animation.svg);
      canvas.setAttribute('aria-label', label('boardKeyboard', { hanzi: data.hanzi }));
      info.replaceChildren(hanziCell(data.hanzi, 'sm'), h('div', {},
        h('strong', { class: 'pinyin', text: data.pinyin }), h('div', { text: data.meaning })));
      examples.replaceChildren(h('h3', { text: label('examples') }), data.examples.length
        ? h('ul', {}, ...data.examples.map((word) => h('li', {}, zhText(word.hanzi), ' ', h('span', { class: 'pinyin', text: word.pinyin }))))
        : h('p', { class: 'muted', text: label('noExamples') }));
      lesson.hidden = false;
      board.after(message);
      resetAttempt();
    } catch { if (!disposed) status('loadError'); }
    finally {
      busy = false;
      another.disabled = levelSelect.disabled = modeSelect.disabled = watch.disabled = clear.disabled = false;
      levelSelect.value = String(level);
      syncReview();
    }
  }


  getPracticeLevel().catch(() => 1).then((value) => { level = value; return load(); });
  another.disabled = levelSelect.disabled = true;
  storage.get('gamification', STREAK_KEY).then((value) => { if (!disposed) showStreak(value); }).catch(() => {});
  return () => {
    disposed = true;
    cancelPointer();
    clearTimeout(hintTimer);
    animation?.stop();
    audio?.close().catch(() => {});
  };
}
