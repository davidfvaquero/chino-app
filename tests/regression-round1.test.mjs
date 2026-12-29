/**
 * regression-round1.test.mjs — mutation-killing tests for the REVIEW.md round-1
 * fixes that had NO test (docs/REVIEW-2.md I19): a revert of each fix must make
 * one of these fail.
 *
 * Covered here:
 *   #7  the SW precache must carry the lesson content (offline #/learn/lessons/*)
 * Run: node --test tests/regression-round1.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { isShellAsset } from '../scripts/lib/shell-assets.mjs';

const ROOT = new URL('../', import.meta.url);

// ---------------------------------------------------------------- REVIEW #7
test('#7 precache: the shell assets include the lesson content, not the dictionary', () => {
  // The lesson index + every lesson JSON must be precached (offline lesson route).
  assert.equal(isShellAsset('src/main.js'), true);
  assert.equal(isShellAsset('icons/icon-192.png'), true);
  assert.equal(isShellAsset('data/lessons/hsk1/index.json'), true);
  assert.equal(isShellAsset('data/lessons/hsk1/lesson-01.json'), true);
  assert.equal(isShellAsset('data/es/lessons/hsk1/index.json'), true);
  assert.equal(isShellAsset('data/readings/hsk1/index.json'), true);
  assert.equal(isShellAsset('data/es/readings/hsk1/index.json'), true);
  assert.equal(isShellAsset('data/themes/index.json'), true);
  assert.equal(isShellAsset('data/grammar/index.json'), true);
  // REVIEW-7 M1: dialogues are small (128 KB per tree) and must work offline
  // on a cold visit, so they belong in the precache too.
  assert.equal(isShellAsset('data/dialogues/index.json'), true);
  assert.equal(isShellAsset('data/dialogues/dialogue-01.json'), true);
  assert.equal(isShellAsset('data/es/dialogues/index.json'), true);
  assert.equal(isShellAsset('data/achievements.json'), true);
  assert.equal(isShellAsset('data/files.json'), true);
  assert.equal(isShellAsset('data/manifest.json'), true);
  // The big data stays in the runtime cache (a preview avoiding ~25 MB here).
  assert.equal(isShellAsset('data/dict/shards/000.json'), false);
  assert.equal(isShellAsset('data/es/dict/shards/000.json'), false);
  assert.equal(isShellAsset('data/strokes/index.json'), false);
  assert.equal(isShellAsset('data/sentences/shards/000.json'), false);
});

test('#7 precache: the built sw.js embeds the shell list (lessons in, dictionary out)', async () => {
  // A missing injection shipped a stale/empty precache once: build for real and
  // read the service worker the browser will download.
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'chino-precache-'));
  try {
    execFileSync(process.execPath, ['scripts/build.mjs'], {
      cwd: fileURLToPath(ROOT),
      env: { ...process.env, OUT_DIR: out },
      stdio: 'pipe',
    });
    const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
    const list = sw.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(list, 'the build injects SHELL_ASSETS into sw.js');
    assert.match(list[1], /lessons\/hsk1\/index\.json/, 'lessons are precached');
    assert.match(list[1], /index\.html/, 'the app shell is precached');
    assert.doesNotMatch(list[1], /dict\/shards/, 'the big dictionary stays in the runtime cache');
    assert.doesNotMatch(list[1], /search-es/, 'the Spanish search index stays in the runtime cache');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------- REVIEW-3 I9
test('I9: the precache carries the small content; offline screens say so', () => {
  assert.equal(isShellAsset('data/readings/hsk1/reading-01.json'), true);
  assert.equal(isShellAsset('data/dict/manifest.json'), false);
  assert.equal(isShellAsset('data/search-es/a.json'), false);
  // sentences stay in the runtime cache (the report's fallback): the screen must
  // say "offline", never "coming soon" — walked in the browser (390x844) since
  // it is a rendered message, not a data rule.
  assert.equal(isShellAsset('data/sentences/shards/000.json'), false);
});

