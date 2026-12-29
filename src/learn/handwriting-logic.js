/**
 * handwriting-logic.js — pure logic for the handwriting board of «Descomponer
 * una palabra» (no storage, no network, no DOM; src/learn/hanzi-write-board.js
 * draws it).
 *
 * validateStroke(points, median, {width,height,expectedIndex,strokeIndex,tolerance})
 * recibe coordenadas de pantalla y mediana ya invertida por toStrokeSet. Sin
 * width/height ambos usan la caja 1024. Devuelve {ok,reason}.
 * modeFeedback(mode,{failures,elapsedMs,totalStrokes,errors}) -> {showHint,score}.
 * gradeAttempt(attempt, medians) -> {errors,score}: «Solo» keeps ink ungraded
 * until the whole attempt; each stroke is matched only against the median in
 * its own position, never against a reordered set.
 */
import { matchStroke, isPoint, pathLengthFromMedian } from './strokes-geometry.js';
import { resample, strokeDistance } from '../extras/strokematch.js';

export function validateStroke(userPoints, medianStroke, { width = 1024, height = width, expectedIndex, strokeIndex, tolerance = 150 } = {}) {
  if (expectedIndex != null && strokeIndex != null && strokeIndex !== expectedIndex) return { ok: false, reason: 'order' };
  if (!(width > 0 && height > 0) || !Array.isArray(userPoints) || !Array.isArray(medianStroke) || userPoints.length < 2 || medianStroke.length < 2 || !userPoints.every(isPoint) || !medianStroke.every(isPoint)) return { ok: false, reason: 'invalid' };
  const points = userPoints.map(([x, y]) => [x * 1024 / width, y * 1024 / height]);
  if (pathLengthFromMedian(points) < 10 || pathLengthFromMedian(medianStroke) < 10) return { ok: false, reason: 'invalid' };
  const forward = strokeDistance(resample(points), resample(medianStroke));
  const backward = strokeDistance(resample([...points].reverse()), resample(medianStroke));
  const reverseMatch = matchStroke([...points].reverse(), medianStroke, { tolerance });
  if (backward + 20 < forward && reverseMatch.ok && backward <= tolerance * 1.5) return { ok: false, reason: 'reversed' };
  const matched = matchStroke(points, medianStroke, { tolerance });
  const start = Math.hypot(points[0][0] - medianStroke[0][0], points[0][1] - medianStroke[0][1]);
  const end = Math.hypot(points.at(-1)[0] - medianStroke.at(-1)[0], points.at(-1)[1] - medianStroke.at(-1)[1]);
  const ok = matched.ok && forward <= tolerance * 1.5 && start <= tolerance * 1.5 && end <= tolerance * 1.5;
  return { ok, reason: ok ? null : 'shape' };
}

export function modeFeedback(mode, { failures = 0, elapsedMs = 0, totalStrokes = 0, errors = 0 } = {}) {
  const showHint = mode === 'guided' || (mode === 'hint' && (failures >= 2 || elapsedMs >= 5000));
  const score = mode === 'solo' && totalStrokes > 0 ? Math.max(0, Math.round(100 * (totalStrokes - errors) / totalStrokes)) : null;
  return { showHint, score };
}

/** Whole «Solo» attempt: errors per stroke, then the score from modeFeedback. */
export function gradeAttempt(attempt, medians) {
  const list = Array.isArray(medians) ? medians : [];
  const errors = list.filter((median, index) => !validateStroke(attempt?.[index], median).ok).length;
  return { errors, score: modeFeedback('solo', { totalStrokes: list.length, errors }).score };
}
