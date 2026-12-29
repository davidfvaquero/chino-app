#!/usr/bin/env node
/**
 * scripts/check-exercise-keys.mjs — data check for the option position of the
 * right answer (REVIEW-app-chino.md, apartado 4: it used to be the first option
 * in 226 of 270 questions).
 *
 * Reads every lesson of public/data/lessons and public/data/es/lessons and
 * counts, per lesson and overall, how often the key sits at each option
 * position. Warns when a position holds more than 40 % of a lesson's choice
 * questions (and fails), so a lesson copied from an old template with the key
 * always first cannot slip in again. Lessons with fewer than 5 choice
 * questions are reported but not judged: with three options, 2 of 4 is already
 * 50 %, so 40 % cannot be reached there.
 *
 * Usage:
 *   node scripts/check-exercise-keys.mjs
 * Exit code 0 = every lesson and the whole data set are under the threshold.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { keyPositionReport } from '../src/learn/option-order.js';
import { lessonFiles } from './spread-lesson-keys.mjs';

const THRESHOLD = 0.4;

const pct = (value) => `${(value * 100).toFixed(1)} %`;

function main() {
  const lessons = lessonFiles().map((file) => {
    const lesson = JSON.parse(readFileSync(file, 'utf8'));
    const rel = file.replace(`${fileURLToPath(new URL('..', import.meta.url))}/public/data/`, '');
    const label = rel.replace('/lessons/', '/').replace(/\.json$/, '');
    return { ...lesson, id: label };
  });
  const report = keyPositionReport(lessons, { threshold: THRESHOLD });
  const positions = report.counts.map((count, position) => `${position + 1}: ${count} (${pct(count / report.total)})`).join('  ');
  console.log(`check-exercise-keys: ${lessons.length} lessons, ${report.total} choice questions`);
  console.log(`  key position overall  ${positions}`);
  let failing = 0;
  for (const entry of report.perLesson) {
    if (entry.tooSmallForThreshold) {
      console.log(`  - ${entry.lessonId}: ${entry.total} questions (small lesson, 40 % not reachable)`);
    }
    for (const warning of entry.warnings) {
      failing += 1;
      console.log(`  FAIL ${entry.lessonId}: position ${warning.position + 1} holds ${warning.count}/${warning.total} (${pct(warning.share)})`);
    }
  }
  for (const warning of report.warnings.filter((w) => w.lessonId === 'all')) {
    failing += 1;
    console.log(`  FAIL all lessons: position ${warning.position + 1} holds ${warning.count}/${warning.total} (${pct(warning.share)})`);
  }
  if (failing) {
    console.log(`check-exercise-keys: ${failing} position(s) over ${pct(THRESHOLD)} — run node scripts/spread-lesson-keys.mjs`);
    process.exit(1);
  }
  console.log(`check-exercise-keys: OK, no position over ${pct(THRESHOLD)}`);
}

main();
