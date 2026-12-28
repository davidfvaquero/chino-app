/**
 * Hanzi del día: lógica pura, sin lectura de almacenamiento ni red.
 * selectHanzi({date, level, words, strokeIndex, history, alternate}) -> entrada HSK o null.
 * words: items del nivel; strokeIndex: índice de strokes. level admite 1..6 o
 * 'hsk1'..'hsk6' (settings.readingLevel); por defecto 1. La UI carga los datos.
 * Permutación fija por nivel y rotación diaria: cualquier ventana de 30 días es
 * distinta si hay >=30 candidatos. Para «otro», guardar en history {day,hanzi},
 * siendo day localDayNumber; pasar las elecciones de los últimos 29 días y las
 * de hoy. Se reservan los próximos 29 titulares para no romper la rotación;
 * si no quedan alternativas devuelve null, nunca un duplicado silencioso. El
 * mismo historial debe usarse al escoger el titular de cada día.
 * screenData(entry, dictionaryEntry, allWords) -> datos de pantalla; dictionaryEntry
 * viene de lookup(hanzi,{spanish:true}); allWords admite entradas HSK y resultados
 * de search(hanzi,{limit:100,spanish:true}) para completar ejemplos; audio es
 * el texto para speak(). Si faltan traducciones o ejemplos, no inventa datos.
 * validateStroke(points, median, {width,height,expectedIndex,strokeIndex,tolerance})
 * recibe coordenadas de pantalla y mediana ya invertida por toStrokeSet. Sin
 * width/height ambos usan la caja 1024. Devuelve {ok,reason}.
 * modeFeedback(mode,{failures,elapsedMs,totalStrokes,errors}) -> {showHint,score}.
 * writingStreak(state,date) -> {lastDay,streak,bestStreak}; persistir en
 * storage por separado de gamification, cuya racha es de actividad general.
 * La UI también puede registrar stroke_done con gamification.record.
 */
import { localDayNumber } from '../day.js';
import { matchStroke, isPoint, pathLengthFromMedian } from './strokes-geometry.js';
import { resample, strokeDistance } from '../extras/strokematch.js';

export function resolveLevel(value) {
  const match = String(value ?? '').match(/^(?:hsk)?([1-6])$/i);
  return match ? Number(match[1]) : 1;
}

const mod = (n, d) => ((n % d) + d) % d;
function hash(text) {
  let h = 2166136261;
  for (const char of text) h = Math.imul(h ^ char.codePointAt(0), 16777619);
  return h >>> 0;
}

export function selectHanzi({ date = new Date(), level = 1, words = [], strokeIndex = {}, history = [], alternate = false } = {}) {
  const n = resolveLevel(level);
  const lookup = strokeIndex.lookup ?? strokeIndex;
  const unique = new Map();
  for (const word of words) {
    if (typeof word?.hanzi === 'string' && /^\p{Script=Han}$/u.test(word.hanzi) && Object.hasOwn(lookup, word.hanzi)) unique.set(word.hanzi, word);
  }
  const pool = [...unique.values()].sort((a, b) => hash(`${n}:${a.hanzi}`) - hash(`${n}:${b.hanzi}`) || a.hanzi.localeCompare(b.hanzi, 'en'));
  if (pool.length < 30) return null;
  const day = localDayNumber(date);
  if (!Number.isFinite(day)) return null;
  const blocked = new Set(history.filter((item) => Number.isInteger(item.day) && item.day >= day - 29 && item.day <= day).map((item) => item.hanzi));
  if (alternate) {
    blocked.add(pool[mod(day, pool.length)].hanzi);
    for (let i = 1; i < 30; i++) blocked.add(pool[mod(day + i, pool.length)].hanzi);
  }
  for (let i = 0; i < pool.length; i++) {
    const candidate = pool[mod(day + i, pool.length)];
    if (!blocked.has(candidate.hanzi)) return candidate;
  }
  return null;
}

export function screenData(entry, dictionaryEntry, allWords = []) {
  if (!entry?.hanzi) return null;
  const examples = allWords.map((word) => ({ ...word, hanzi: word?.hanzi ?? word?.simp, pinyin: word?.pinyin ?? word?.pinyinTone ?? '' }))
    .filter((word) => word.hanzi && word.hanzi !== entry.hanzi && word.hanzi.includes(entry.hanzi));
  const unique = [...new Map(examples.map((word) => [word.hanzi, word])).values()].slice(0, 2);
  return { hanzi: entry.hanzi, pinyin: entry.pinyin ?? '', meaningEs: dictionaryEntry?.defsEs?.[0] ?? '', examples: unique, audio: entry.hanzi };
}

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

export function writingStreak(state = {}, date = new Date()) {
  const day = localDayNumber(date);
  if (!Number.isFinite(day)) return { ...state };
  if (Number.isInteger(state.lastDay) && day <= state.lastDay) return { ...state };
  const streak = day === state.lastDay + 1 ? (state.streak ?? 0) + 1 : 1;
  return { lastDay: day, streak, bestStreak: Math.max(state.bestStreak ?? 0, streak) };
}

export function modeFeedback(mode, { failures = 0, elapsedMs = 0, totalStrokes = 0, errors = 0 } = {}) {
  const showHint = mode === 'guided' || (mode === 'hint' && (failures >= 2 || elapsedMs >= 5000));
  const score = mode === 'solo' && totalStrokes > 0 ? Math.max(0, Math.round(100 * (totalStrokes - errors) / totalStrokes)) : null;
  return { showHint, score };
}
