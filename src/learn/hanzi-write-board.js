/**
 * Lienzo de escritura a mano reutilizable (sin «del día»): un hanzi, los tres
 * modos (Guiado / Con pista / Solo), validación trazo a trazo contra las
 * medianas, animación al terminar y teclado (Enter/Espacio escribe el trazo
 * actual con el lienzo enfocado).
 *
 * createWritingBoard({ set, hanzi, mode, onComplete, onReset, onMiss }) ->
 *   { element, reset(), focus(), dispose() }
 * `set` es lo que devuelve loadStrokes(): { strokes: [svgPath], medians: [[[x,y]]] }.
 * `mode` ('guided' | 'hint' | 'solo') es el modo con el que empieza el lienzo;
 * por defecto 'guided'. `onComplete({hanzi, mode})` al acabar el hanzi y
 * `onMiss()` en cada trazo fallido o intento «Solo» con errores (para contar
 * cuántas veces se escribe bien o mal).
 * Los textos son los de `hanziDia.*` (mismos modos y mensajes que la pantalla
 * antigua); el CSS sale de hanzi-dia.css.js, que la pantalla ya inyecta.
 */
import { h } from '../dom.js';
import { t } from '../i18n.js';
import { collectPoint, canvasInk } from '../extras/draw.js';
import { OUTLINE_FLIP, VIEW_BOX_SIZE as SIZE } from './strokes-data.js';
import { createStrokeAnimation, svgEl } from './strokes-svg.js';
import { medianToPath, resamplePolyline } from './strokes-geometry.js';
import { modeFeedback, validateStroke } from './hanzi-dia-logic.js';
import { gradeAttempt } from './hanzi-dia-practice.js';

const MODES = ['guided', 'hint', 'solo'];
const HINT_DELAY = 5000;
const label = (key, params) => t(`hanziDia.${key}`, params);
let boards = 0;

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

export function createWritingBoard({ set, hanzi, mode: startMode = 'guided', onComplete, onReset, onMiss } = {}) {
  const suffix = String((boards += 1));
  const modeId = `hanzi-write-mode-${suffix}`;
  const helpId = `hanzi-write-help-${suffix}`;
  let disposed = false;
  let mode = MODES.includes(startMode) ? startMode : 'guided';
  let strokes = [];
  let pointer = null;
  let live = null;
  let complete = false;
  let soloScore = null;
  let failures = 0;
  let hint = false;
  let hintTimer;
  let audio;

  const canvas = h('canvas', { width: SIZE, height: SIZE, tabindex: '0', role: 'application', 'aria-describedby': helpId });
  const ink = canvas.getContext?.('2d') ?? null;
  const guide = svgEl('g', { class: 'hanzi-dia-guide' });
  const accepted = svgEl('g');
  const diagrams = svgEl('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, 'aria-hidden': 'true' }, accepted, guide);
  const board = h('div', { class: 'hz-cell hanzi-dia-board' }, diagrams, canvas);
  const message = h('p', { class: 'hanzi-dia-status', role: 'status' });
  const help = h('p', { class: 'muted', id: helpId });
  const status = (key, params) => { message.textContent = key ? label(key, params) : ''; };
  const modeSelect = h('select', { class: 'field', id: modeId, onchange: () => { mode = modeSelect.value; resetAttempt(); } },
    ...MODES.map((value) => h('option', { value, text: label(value) })));
  modeSelect.value = mode;
  const watch = h('button', { type: 'button', class: 'btn sm', text: label('watch'), onclick: () => (animation.state() === 'playing' ? stopAnimation() : playAnimation()) });
  const clear = h('button', { type: 'button', class: 'btn sm', text: label('clear'), onclick: resetAttempt });
  const element = h('div', { class: 'hanzi-dia stack palabra-board' },
    h('label', { for: modeId, text: label('mode') }, modeSelect),
    help, board, message, h('div', { class: 'cluster' }, watch, clear));

  let animation = createStrokeAnimation(set, {
    reduced: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    onState: ({ state, index }) => {
      if (state === 'playing') status('watching', { current: index + 1, total: set.strokes.length });
      else if (state === 'done') {
        if (complete || soloScore != null) { stopAnimation(); return; }
        watch.textContent = label('watch');
        canvas.style.visibility = '';
        status('watched');
      }
    },
  });
  animation.svg.classList.add('hanzi-dia-animation');
  board.append(animation.svg);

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
      if (!disposed && animation.state() !== 'playing') status('hintShown');
    }, HINT_DELAY);
  }

  function cancelPointer() {
    if (pointer != null && canvas.hasPointerCapture?.(pointer)) canvas.releasePointerCapture(pointer);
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
    onReset?.();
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
    } catch { /* el sonido es opcional */ }
  }

  function finish() {
    clearTimeout(hintTimer);
    complete = true;
    accepted.replaceChildren(...set.strokes.map((path) => outline(path, 'hanzi-dia-accepted')));
    drawGuide();
    drawInk();
    playAnimation();
    onComplete?.({ hanzi, mode });
  }

  function point(event) {
    const { x, y } = collectPoint(event, canvas);
    return [x * SIZE / canvas.clientWidth, y * SIZE / canvas.clientHeight];
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (soloScore != null || complete || pointer != null || event.button !== 0 || !event.isPrimary) return;
    if (animation.state() === 'done') stopAnimation();
    pointer = event.pointerId;
    canvas.setPointerCapture?.(pointer);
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
      else { soloScore = score; onMiss?.(); navigator.vibrate?.(35); drawInk(); sayProgress(); }
      return;
    }
    const result = validateStroke(attempt, set.medians[index]);
    if (!result.ok) {
      failures++;
      onMiss?.();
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
  canvas.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (soloScore != null || complete) return;
    if (animation.state() === 'done') stopAnimation();
    submitStroke(set.medians[strokes.length].map(([x, y]) => [x, y]));
  });
  canvas.setAttribute('aria-label', label('boardKeyboard', { hanzi }));

  resetAttempt();

  return {
    element,
    reset: resetAttempt,
    focus: () => canvas.focus?.(),
    dispose() {
      disposed = true;
      cancelPointer();
      clearTimeout(hintTimer);
      animation?.stop();
      animation?.svg.remove();
      audio?.close?.().catch(() => {});
    },
  };
}
