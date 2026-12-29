/**
 * Descomponer una palabra — lógica pura (sin DOM, sin red, sin almacenamiento).
 *
 * splitQuery(text) -> { text, kind: 'empty'|'hanzi'|'latin', units }
 *   units = [{ kind: 'word', text, chars: [..] } | { kind: 'text', text }]
 *   Cada tirada de hanzi es una unidad 'word' (con sus caracteres); todo lo
 *   demás (letras, números, pinyin) se agrupa en unidades 'text'. Los espacios
 *   y la puntuación entre tiradas no generan unidad. `kind` es 'hanzi' cuando
 *   hay al menos una tirada de hanzi. Entrada vacía -> kind 'empty', units [].
 *   Una tirada de hanzi sin entrada exacta en el diccionario se trocea con
 *   segment() en la pantalla; aquí no se hace red.
 *
 * charsOf(text)       -> sus caracteres (respeta pares subrogados)
 * isHanziChar(ch)     -> true para un carácter de escritura china
 * glossOf(entry)      -> primera definición en español, o en inglés si no hay
 * charCard({...})     -> fila de un hanzi: pinyin, significado, radical, trazos
 * wordCard({...})     -> la palabra entera con sus filas de hanzi
 * joinWritten(chars)  -> '图, 书, 馆' (para el resumen)
 *
 * Datos que llegan ya resueltos (la pantalla los carga):
 *   entry        { pinyinTone, defs[], defsEs[] } de src/dictionary.js o null
 *   strokes      número de trazos, o null cuando el dato no existe
 *   decomposition{ parts[], radical } de src/learn/radicals.js o null
 *   radicalInfo  { symbol, pinyin } del índice Kangxi o null
 *   common       [{ hanzi, pinyin, meaning }] palabras que usan el hanzi
 */

const HANZI_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function isHanziChar(ch) {
  return HANZI_RE.test(String(ch ?? ''));
}

export function charsOf(text) {
  return [...String(text ?? '')];
}

/** 'nǐ hǎo' / 'ni3hao3' -> 'nǐ hǎo' (solo para mostrar; no convierte tonos). */
const toList = (list) => {
  if (Array.isArray(list)) return list.map((def) => String(def ?? '').trim()).filter(Boolean);
  const value = String(list ?? '').trim();
  return value ? [value] : [];
};
/** Definición «limpia»: sin la notación cruda de CC-CEDICT ni remisiones. */
const isClean = (def) => !/[|[\]<>]/.test(def) && !/^(variante|abreviatura|véase|forma de|variant|abbr\.|see |old variant)/i.test(def);
function firstDef(list) {
  const defs = toList(list);
  return defs.find(isClean) ?? defs[0] ?? '';
}

export function glossOf(entry) {
  if (!entry) return '';
  return firstDef(entry.defsEs) || firstDef(entry.defs);
}

/** true cuando el significado que se muestra está en inglés (no hay español). */
export function glossIsEnglish(entry) {
  return Boolean(entry) && !firstDef(entry.defsEs) && Boolean(firstDef(entry.defs));
}

/**
 * true cuando la única definición de la entrada es una remisión
 * («variante de», «abreviatura de», «véase») o lleva la notación cruda de
 * CC-CEDICT: sirve para preferir otra entrada del mismo carácter (书「abreviatura
 * de 書經» frente a 书「libro»).
 */
export function glossIsReference(entry) {
  const defs = toList(entry?.defsEs).length ? toList(entry?.defsEs) : toList(entry?.defs);
  return !defs.some(isClean);
}

export function splitQuery(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { text: '', kind: 'empty', units: [] };
  const units = [];
  let run = '';
  let rest = '';
  const flushRun = () => {
    if (run) units.push({ kind: 'word', text: run, chars: charsOf(run) });
    run = '';
  };
  const flushRest = () => {
    const value = rest.replace(/\s+/g, ' ').trim();
    if (value) units.push({ kind: 'text', text: value });
    rest = '';
  };
  for (const ch of raw) {
    if (isHanziChar(ch)) {
      flushRest();
      run += ch;
    } else {
      flushRun();
      rest += ch;
    }
  }
  flushRun();
  flushRest();
  const kind = units.some((unit) => unit.kind === 'word') ? 'hanzi' : 'latin';
  return { text: raw, kind, units };
}

export function charCard({ hanzi, entry = null, strokes = null, decomposition = null, radicalInfo = null, common = [] } = {}) {
  const parts = Array.isArray(decomposition?.parts) ? decomposition.parts.filter((part) => part && part !== '？' && part !== '?') : [];
  const radicalSymbol = decomposition?.radical ?? radicalInfo?.symbol ?? '';
  return {
    hanzi: String(hanzi ?? ''),
    pinyin: entry?.pinyinTone ?? entry?.pinyin ?? '',
    meaning: glossOf(entry),
    meaningIsEnglish: glossIsEnglish(entry),
    strokeCount: Number.isFinite(strokes) ? strokes : null,
    radical: radicalSymbol ? { symbol: radicalSymbol, pinyin: radicalInfo?.pinyin ?? '' } : null,
    parts,
    common: (Array.isArray(common) ? common : [])
      .filter((word) => word?.hanzi && word.hanzi !== hanzi)
      .slice(0, 3),
  };
}

export function wordCard({ word, entry = null, chars = [] } = {}) {
  const rows = Array.isArray(chars) ? chars : [];
  // El pinyin de la palabra manda: una lectura por hanzi cuando cuadra el número
  // de sílabas (书 solo no dice «shū», dice «Shū» como nombre propio).
  const syllables = String(entry?.pinyinTone ?? entry?.pinyin ?? '').trim().split(/\s+/).filter(Boolean);
  const aligned = rows.length === syllables.length ? rows.map((row, i) => ({ ...row, pinyin: syllables[i] })) : rows;
  const fallbackPinyin = rows.map((row) => row.pinyin).filter(Boolean).join(' ');
  return {
    hanzi: String(word ?? ''),
    pinyin: entry?.pinyinTone ?? entry?.pinyin ?? fallbackPinyin,
    meaning: glossOf(entry),
    meaningIsEnglish: glossIsEnglish(entry),
    known: Boolean(entry),
    chars: aligned,
  };
}

/** '图' -> '图'; ['图','书'] -> '图, 书'. */
export function joinWritten(chars) {
  return (Array.isArray(chars) ? chars : []).filter(Boolean).join(', ');
}

/* ------------------------------------------------ escritura (memorizar) --- */

/** Clave (ajustes) del registro «Escrita hoy»: `{ day, words }`. */
export const WRITTEN_TODAY_KEY = 'wotdWritten';

/**
 * Suma una escritura al contador de un hanzi: `{ [hanzi]: { ok, bad } }`.
 * `kind` es 'ok' (lo terminó) o 'bad' (trazo fallido / intento «Solo» con
 * errores). Devuelve un mapa nuevo; el que entra no se toca.
 */
export function countWrite(counts, hanzi, kind = 'ok') {
  const map = counts && typeof counts === 'object' ? counts : {};
  const current = map[hanzi] ?? {};
  const next = { ok: Number(current.ok) || 0, bad: Number(current.bad) || 0 };
  if (kind === 'bad') next.bad += 1;
  else next.ok += 1;
  return { ...map, [hanzi]: next };
}

/** Cuántas veces se ha escrito bien ese hanzi («Escrito N veces»). */
export function writtenTimes(counts, hanzi) {
  return Number(counts?.[hanzi]?.ok) || 0;
}

/** Registro de «Escrita hoy»: `{ day, words: [...] }` con la palabra añadida. */
export function markWrittenToday(record, word, day) {
  const words = record?.day === day && Array.isArray(record.words) ? record.words : [];
  return { day, words: words.includes(word) ? words : [...words, word] };
}

/** true si esa palabra ya se escribió hoy (la tarjeta enseña «Escrita hoy ✓»). */
export function isWrittenToday(record, word, day) {
  return Boolean(record?.day === day && Array.isArray(record.words) && record.words.includes(word));
}
