#!/usr/bin/env node
/**
 * scripts/spread-lesson-keys.mjs — spread the right answer across the option
 * positions of the committed lesson data (REVIEW-app-chino.md, apartado 4:
 * the key was the first option in 226 of 270 questions).
 *
 * What it does: for every choice question of every lesson it moves the answer
 * to `(hash(lesson id) + question ordinal) % option count`, which rotates the
 * key through the positions (2/2/1 in a five-question lesson, so no position
 * reaches 40 %). The runtime shuffle (src/learn/option-order.js) already
 * shuffles on screen; this keeps the source data honest for data checks, for
 * anyone reading a lesson file, and for the other exercise types.
 *
 * Reproducible and idempotent: the target depends only on the lesson id and the
 * question's ordinal, never on the current order — running it twice changes
 * nothing. The rewrite is surgical: only the `"options": [...]` arrays that
 * actually change are re-emitted, so the diff stays readable and the rest of
 * each file (number formatting, line layout) is untouched. Relational answers
 * («both are correct», «ambas son correctas») are never moved.
 *
 * Usage:
 *   node scripts/spread-lesson-keys.mjs           # rewrite public/data/{,es/}lessons
 *   node scripts/spread-lesson-keys.mjs --check   # exit 1 if anything would move
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spreadLessonKeys } from '../src/learn/option-order.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Every file under `base`, relative, sorted (readdir recursive keeps node >=20). */
function walk(base) {
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath ?? entry.path}/${entry.name}`.replace(`${base}/`, ''))
    .sort();
}

/** Every lesson file of the English tree and of the translated `es` tree. */
export function lessonFiles(root = ROOT) {
  const out = [];
  for (const tree of ['public/data/lessons', 'public/data/es/lessons']) {
    const base = `${root.replace(/\/$/, '')}/${tree}`;
    const files = walk(base)
      .filter((name) => !name.endsWith('index.json') && !name.endsWith('files.json'))
      .filter((name) => /lesson-.*\.json$/.test(name) || name === 'tones.json');
    for (const name of files) out.push(`${base}/${name}`);
  }
  return out;
}

/** End index (exclusive) of the `]` closing the array that starts at `open`. */
function closeOf(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"') quote = '"';
    else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error('spread-lesson-keys: unterminated options array');
}

const inline = (options) => `[${options.map((value) => JSON.stringify(value)).join(', ')}]`;

/** Multi-line array kept multi-line, with the same indentation as before. */
function formatted(options, original) {
  if (!original.includes('\n')) return inline(options);
  const firstLine = original.slice(original.indexOf('\n') + 1).split('\n')[0];
  const indent = firstLine.match(/^\s*/)[0];
  const closeLine = original.slice(original.lastIndexOf('\n') + 1);
  const closeIndent = closeLine.match(/^\s*/)[0];
  const lines = options.map((value, index) => `${indent}${JSON.stringify(value)}${index < options.length - 1 ? ',' : ''}`);
  return `[\n${lines.join('\n')}\n${closeIndent}]`;
}

/**
 * Rewrites `text` so each `"options": [...]` array, in document order, carries
 * `optionsLists[i]`. Arrays whose text is already right are left byte-for-byte.
 */
export function replaceOptionLists(text, optionsLists) {
  const spans = [];
  const pattern = /"options"\s*:/g;
  let match;
  while ((match = pattern.exec(text))) {
    const open = text.indexOf('[', match.index + match[0].length);
    if (open < 0) throw new Error('spread-lesson-keys: options without an array');
    const end = closeOf(text, open);
    spans.push({ start: open, end });
    pattern.lastIndex = end;
  }
  if (spans.length !== optionsLists.length) {
    throw new Error(`spread-lesson-keys: ${spans.length} option arrays in the text, ${optionsLists.length} parsed`);
  }
  let out = '';
  let cursor = 0;
  spans.forEach((span, index) => {
    out += text.slice(cursor, span.start);
    out += formatted(optionsLists[index], text.slice(span.start, span.end));
    cursor = span.end;
  });
  return out + text.slice(cursor);
}

/** Option lists of one lesson, in file order, after spreading the keys. */
export function spreadLists(lesson) {
  const spread = spreadLessonKeys(lesson);
  return (spread.exercises ?? [])
    .filter((exercise) => Array.isArray(exercise?.options))
    .map((exercise) => exercise.options.map((value) => String(value)));
}

function main() {
  const check = process.argv.includes('--check');
  let changed = 0;
  for (const file of lessonFiles()) {
    const text = readFileSync(file, 'utf8');
    const lesson = JSON.parse(text);
    const lists = spreadLists(lesson);
    const before = (lesson.exercises ?? [])
      .filter((exercise) => Array.isArray(exercise?.options))
      .map((exercise) => exercise.options.map((value) => String(value)));
    const moved = lists.some((list, index) => list.some((value, i) => value !== before[index][i]));
    if (!moved) continue;
    changed += 1;
    const next = replaceOptionLists(text, lists);
    if (check) {
      console.log(`would move: ${file.replace(`${ROOT}/`, '')}`);
      continue;
    }
    writeFileSync(file, next);
    console.log(`spread: ${file.replace(`${ROOT}/`, '')}`);
  }
  console.log(`spread-lesson-keys: ${changed} file${changed === 1 ? '' : 's'} ${check ? 'would change' : 'changed'}`);
  if (check && changed) process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
