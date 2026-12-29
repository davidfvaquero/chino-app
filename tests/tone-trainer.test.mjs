import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PAIR_KEYS, SESSION_ROUNDS, WEAK_SHARE, REPEAT_DELAY, MASTERY, MODES, NEXT_MODE,
  createRng, mulberry32, hashSeed, shuffle,
  pairKeyOf, pairKeyOfWord,
  buildPool, poolPairs, easyPairKeys,
  emptyStats, normalizeStats, recordAnswer, topConfusion, accuracyOf,
  worstPairs, pairWeight, pairMastery, modeMastery, advanceHint,
  createSession, isSessionDone, sessionProgress, modePairs, weakPairsOf,
  nextRound, answerRound, scheduleRepeat, optionKeys, practiceShare, weakSlot,
} from '../src/learn/tone-trainer-gen.js';
import { agruparPorPares } from '../src/learn/tone-pairs-data.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const audioIndex = read('../public/audio/index.json');
const levelItems = (levels) => levels.flatMap((level) =>
  read(`../public/data/hsk/${level}.json`).items.map((item) => ({ ...item, level })));

const items13 = levelItems([1, 2, 3]);
const items46 = levelItems([4, 5, 6]);
const pool = buildPool(items13, { audioIndex });

/** Stats where `weak` pairs have `attempts` answers all wrong and the rest all right. */
function statsWith(weak, { attempts = 10, wrong = 0 } = {}) {
  let stats = emptyStats();
  for (const key of PAIR_KEYS) {
    const hits = weak.includes(key) ? wrong : attempts;
    for (let i = 0; i < attempts; i += 1) {
      stats = recordAnswer(stats, { pair: key, answered: key, correct: i < hits });
    }
  }
  return stats;
}

function sessionRounds(session, options, count) {
  const rounds = [];
  let state = session;
  for (let i = 0; i < count; i += 1) {
    const step = nextRound(state, options);
    if (!step.round) break;
    state = step.session;
    rounds.push(step.round);
  }
  return { rounds, session: state };
}

/* --------------------------------------------------------------- claves -- */

test('la clave de par usa el criterio de tone-pairs-data: 3+3 se queda en 3-3', () => {
  assert.equal(pairKeyOf('ni3 hao3'), '3-3');
  assert.equal(pairKeyOf('xie4xie5'), '4-0');
  assert.equal(pairKeyOf('bu2 dan4'), '2-4');
  assert.equal(pairKeyOf('ai4'), null, 'una sílaba no es un par');
  assert.equal(pairKeyOf('hua1r5'), null, 'erhua fuera');
  assert.equal(pairKeyOf('wo3 men5 hao3'), null, 'tres sílabas fuera');
  assert.equal(pairKeyOf(null), null);

  // The same words the screen groups, under the same key.
  const groups = agruparPorPares(items13);
  assert.deepEqual(Object.keys(groups).sort(), [...PAIR_KEYS].sort());
  for (const [key, words] of Object.entries(groups)) {
    for (const word of words) assert.equal(pairKeyOfWord(word), key, word.hanzi);
  }
  // 3+3 words carry the sandhi note but keep the '3-3' key (criteria shared
  // with tone-pairs-data.js): never a synthetic '2-3'.
  const san33 = groups['3-3'][0];
  assert.ok(san33?.sandhi, 'toda palabra 3-3 lleva la nota de sandhi');
  assert.equal(pairKeyOfWord(san33), '3-3', 'el sandhi no cambia la clave');
  assert.equal(pairKeyOf('ni3 hao3'), '3-3');
  assert.equal(pairKeyOf('ni2 hao3'), '2-3');
});

/* ------------------------------------------------------------------ pool -- */

test('el pool solo acepta bisílabas con audio y abre HSK 4-6 solo con fichero', () => {
  assert.equal(pool.words.length, 331);
  for (const word of pool.words) {
    assert.equal(pairKeyOfWord(word), word.pair);
    assert.ok(audioIndex[word.hanzi], `${word.hanzi} sin audio`);
    assert.ok(word.pinyin && word.hanzi);
  }
  assert.equal(poolPairs(pool).length, 20);

  // HSK 4-6 only enters with a pre-generated file, never for TTS alone.
  const ttsOnly = buildPool([...items13, ...items46], { ttsAvailable: true });
  assert.equal(ttsOnly.words.length, 331);
  const withAudio = buildPool([...items13, ...items46], { audioIndex, ttsAvailable: true });
  assert.ok(withAudio.words.length > pool.words.length);
  for (const word of withAudio.words.filter((entry) => entry.level > 3)) assert.ok(audioIndex[word.hanzi]);

  // A predicate works too, and one-syllable words never enter.
  const one = buildPool([{ hanzi: '爱', pinyin: 'ài', pinyinNumeric: 'ai4', english: 'love', level: 1 }], {
    hasAudio: () => true,
  });
  assert.equal(one.words.length, 0);
});

/* ------------------------------------------------------------------- rng -- */

test('el generador con semilla es determinista y la semilla cambia la secuencia', () => {
  const a = createRng(7);
  const b = createRng(7);
  const first = Array.from({ length: 20 }, () => a());
  assert.deepEqual(first, Array.from({ length: 20 }, () => b()));
  for (const value of first) assert.ok(value >= 0 && value < 1);
  assert.notDeepEqual(first, Array.from({ length: 20 }, () => createRng(8)()));
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], createRng(3)), shuffle([1, 2, 3, 4, 5], createRng(3)));
  assert.equal(mulberry32(hashSeed('x'))(), mulberry32(hashSeed('x'))());
});

test('dos sesiones con la misma semilla dan las mismas rondas', () => {
  const run = (seed) => {
    const session = createSession({ seed, mode: 'all', rounds: 30, pool });
    return sessionRounds(session, { pool, stats: emptyStats() }, 30);
  };
  const one = run(42);
  const two = run(42);
  assert.equal(one.rounds.length, 30);
  assert.deepEqual(one.rounds, two.rounds);
  assert.deepEqual(one.session, two.session);
  assert.notDeepEqual(run(43).rounds.map((round) => round.hanzi), one.rounds.map((round) => round.hanzi));
  // Same seed, answered the same way: same stats and same repeats.
  const played = (seed) => {
    let state = createSession({ seed, mode: 'all', rounds: 12, pool });
    let stats = emptyStats();
    const seen = [];
    for (let i = 0; i < 12; i += 1) {
      const step = nextRound(state, { pool, stats });
      const answered = step.round.index % 3 === 0 ? PAIR_KEYS[0] : step.round.pair;
      const graded = answerRound(step.session, step.round, answered, { stats });
      state = graded.session;
      stats = graded.stats;
      seen.push([step.round.hanzi, answered]);
    }
    return { seen, stats, queue: state.queue };
  };
  assert.deepEqual(played(9), played(9));
});

/* ---------------------------------------------------------- ponderación -- */

test('la selección pesa hacia los pares flojos', () => {
  const weak = '1-1';
  const stats = statsWith([weak], { attempts: 20, wrong: 0 });
  assert.ok(pairWeight(stats, weak) > pairWeight(stats, '4-4') * 3);
  assert.equal(pairWeight(emptyStats(), '2-2'), 3, 'sin intentos, 1 de cada 3');

  let counts = new Map();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const { rounds } = sessionRounds(
      createSession({ seed, mode: 'all', rounds: 50, pool }),
      { pool, stats },
      50,
    );
    for (const round of rounds) counts.set(round.pair, (counts.get(round.pair) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const weakest = counts.get(weak) ?? 0;
  const uniform = total / PAIR_KEYS.length;
  const most = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  assert.equal(most, weak);
  assert.ok(weakest > uniform * 2.5, `${weakest} vs ${uniform}`);
});

/* -------------------------------------------------------------- 70 / 30 -- */

test('la sesión de puntos flojos sirve un 70 % de los 3 peores pares', () => {
  const worst = ['1-0', '2-3', '4-4'];
  const stats = statsWith(worst);
  assert.deepEqual(weakPairsOf(stats, pool), worst);
  assert.equal(practiceShare(10).weak, 7);
  assert.equal(practiceShare(0), null);
  assert.equal(Array.from({ length: 10 }, (_, i) => weakSlot(4, i)).filter(Boolean).length, 7);

  const run = (seed, rounds) => sessionRounds(
    createSession({ seed, mode: 'weak', rounds, pool }),
    { pool, stats },
    rounds,
  ).rounds;
  const weakShare = (rounds) => rounds.filter((round) => worst.includes(round.pair)).length;

  // A 10-round run: exactly 7 weak rounds, and the same plan for the same seed.
  const ten = run(4, 10);
  assert.equal(weakShare(ten), 7);
  assert.equal(ten.length, 10);
  assert.deepEqual(ten.map((round) => worst.includes(round.pair)), run(4, 10).map((round) => worst.includes(round.pair)));

  // Four hundred rounds (8 seeds × 50) keep the exact 70 / 30 split.
  let weak = 0;
  let total = 0;
  for (let seed = 1; seed <= 8; seed += 1) {
    const rounds = run(seed, 50);
    total += rounds.length;
    weak += weakShare(rounds);
  }
  assert.equal(total, 400);
  assert.equal(weak, 280);
  assert.equal(weak / total, WEAK_SHARE);
});

/* --------------------------------------------------- repetición de fallos -- */

test('una palabra fallada vuelve de 3 a 6 rondas después', () => {
  const delays = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    let session = createSession({ seed, mode: 'all', rounds: 0, pool });
    const stats = emptyStats();
    const first = nextRound(session, { pool, stats });
    session = first.session;
    const failed = first.round;
    const graded = answerRound(session, failed, PAIR_KEYS.find((key) => key !== failed.pair), { stats });
    session = graded.session;
    assert.equal(session.queue.length, 1);
    const due = session.queue[0].dueRound;
    const delay = due - failed.index;
    assert.ok(delay >= REPEAT_DELAY[0] && delay <= REPEAT_DELAY[1], `retraso ${delay}`);
    delays.add(delay);

    let sawEarly = false;
    let seen = null;
    for (let i = 0; i < REPEAT_DELAY[1] + 2; i += 1) {
      const step = nextRound(session, { pool, stats });
      session = step.session;
      if (step.round.index < due && step.round.review) sawEarly = true;
      if (step.round.index === due) seen = step.round;
    }
    assert.ok(seen, 'no llegó la ronda esperada');
    assert.equal(seen.hanzi, failed.hanzi, 'la palabra fallada vuelve');
    assert.equal(seen.pair, failed.pair);
    assert.equal(seen.review, true);
    assert.equal(sawEarly, false, 'nada de la cola sale antes de tiempo');
    assert.equal(session.queue.length, 0, 'la cola se vacía');
  }
  assert.ok(delays.has(REPEAT_DELAY[0]) && delays.has(REPEAT_DELAY[1]), `retrasos vistos ${[...delays]}`);
});

test('un acierto no encola repeticiones y fallar dos veces la misma palabra no duplica', () => {
  let session = createSession({ seed: 3, mode: 'easy', rounds: 0, pool });
  const stats = emptyStats();
  const step = nextRound(session, { pool, stats });
  const ok = answerRound(step.session, step.round, step.round.pair, { stats });
  assert.equal(ok.correct, true);
  assert.equal(ok.session.queue.length, 0);

  const once = scheduleRepeat(ok.session, step.round);
  const twice = scheduleRepeat(once, step.round);
  assert.equal(twice.queue.filter((entry) => entry.hanzi === step.round.hanzi).length, 1);
});

/* ---------------------------------------------------------------- stats -- */

test('las estadísticas por par se actualizan sin mutar y guardan la confusión', () => {
  const before = emptyStats();
  const snapshot = JSON.stringify(before);
  const after = recordAnswer(before, { pair: '2-3', answered: '3-3' });
  assert.equal(JSON.stringify(before), snapshot, 'el estado de entrada no se toca');
  assert.equal(after.pairs['2-3'].attempts, 1);
  assert.equal(after.pairs['2-3'].correct, 0);
  assert.deepEqual(after.pairs['2-3'].confusions, { '3-3': 1 });
  assert.deepEqual(topConfusion(after, '2-3'), { pair: '3-3', count: 1 });
  assert.equal(topConfusion(after, '4-4'), null);

  let stats = after;
  stats = recordAnswer(stats, { pair: '2-3', answered: '3-3' });
  stats = recordAnswer(stats, { pair: '2-3', answered: '2-3' });
  assert.deepEqual(topConfusion(stats, '2-3'), { pair: '3-3', count: 2 });
  assert.equal(stats.pairs['2-3'].attempts, 3);
  assert.equal(stats.pairs['2-3'].correct, 1);
  assert.equal(accuracyOf(stats.pairs['2-3']), 1 / 3);

  // Serializable: JSON / structuredClone round-trip keeps every pair.
  assert.deepEqual(JSON.parse(JSON.stringify(stats)), stats);
  assert.deepEqual(structuredClone(stats), stats);
  assert.equal(Object.keys(stats.pairs).length, 20);
  assert.equal(stats.version, 1);

  // Whatever storage returns, the shape comes back usable.
  const repaired = normalizeStats({ pairs: { '2-3': { attempts: 4, correct: 9, confusions: { '9-9': 3, '3-3': 2.7 } }, nope: {} } });
  assert.equal(repaired.pairs['2-3'].attempts, 4);
  assert.equal(repaired.pairs['2-3'].correct, 4, 'aciertos nunca > intentos');
  assert.deepEqual(repaired.pairs['2-3'].confusions, { '3-3': 2 });
  assert.equal(Object.keys(repaired.pairs).length, 20);
  assert.deepEqual(normalizeStats(null), emptyStats());
  assert.throws(() => recordAnswer(stats, { pair: '9-9' }), TypeError);
});

test('los 3 peores pares salen de los pares con respuestas; los no practicados, al final', () => {
  const stats = statsWith(['1-1', '2-2', '3-3', '4-4']);
  const worst = worstPairs(stats);
  assert.equal(worst.length, 3);
  assert.deepEqual(worst.map((row) => row.pair), ['1-1', '2-2', '3-3']);
  for (const row of worst) assert.equal(row.accuracy, 0);

  // A miss in a short session counts: the pair that failed is listed and the
  // never-practised pairs stay behind it (fallo de «Mis tonos»).
  let few = emptyStats();
  few = recordAnswer(few, { pair: '3-3', answered: '1-1' });
  few = recordAnswer(few, { pair: '3-3', answered: '3-3' });
  const short = worstPairs(few);
  assert.equal(short[0].pair, '3-3');
  assert.equal(short[0].accuracy, 0.5);
  assert.ok(short.slice(1).every((row) => row.attempts === 0), 'los no practicados van al final');
  assert.equal(weakPairsOf(few, pool)[0], '3-3', 'la práctica floja carga hacia el par real');

  // Only answered pairs fill the list while there are enough of them.
  let mixed = few;
  mixed = recordAnswer(mixed, { pair: '4-4', answered: '4-4' });
  assert.deepEqual(worstPairs(mixed, { count: 20 }).slice(0, 2).map((row) => row.pair), ['3-3', '4-4']);
  assert.ok(worstPairs(mixed, { count: 20 }).slice(2).every((row) => row.attempts === 0));

  // Nothing answered: the list fills with unseen pairs, in grid order.
  assert.deepEqual(worstPairs(emptyStats()).map((row) => row.pair), PAIR_KEYS.slice(0, 3));
});

/* --------------------------------------------------------------- sesión -- */

test('el modo pares fáciles se limita a 4 pares en las opciones', () => {
  const easy = easyPairKeys(pool);
  assert.equal(easy.length, 4);
  const session = createSession({ seed: 11, mode: 'easy', rounds: 40, pool });
  assert.deepEqual(session.easyPairs, easy);
  const { rounds } = sessionRounds(session, { pool, stats: emptyStats() }, 40);
  assert.equal(rounds.length, 40);
  for (const round of rounds) {
    assert.ok(easy.includes(round.pair), 'la respuesta es de los 4 pares');
    assert.equal(round.options.length, 4);
    assert.deepEqual([...round.options].sort(), [...easy].sort());
    assert.equal(new Set(round.options).size, 4);
    assert.ok(round.options.includes(round.pair));
  }
  // The 20-pair mode still offers 4 options, drawn from the whole grid.
  const all = modePairs(createSession({ seed: 1, mode: 'all', rounds: 10, pool }), pool);
  assert.equal(all.length, 20);
  for (let i = 0; i < 20; i += 1) {
    const options = optionKeys('2-3', { session: createSession({ seed: 1, mode: 'all', rounds: 10, pool }), pool, rng: createRng(i) });
    assert.equal(options.length, 4);
    assert.equal(new Set(options).size, 4);
    assert.ok(options.includes('2-3'));
  }
});

test('la sesión termina a las 10 o 20 rondas y sigue abierta sin límite', () => {
  for (const size of [10, 20]) {
    assert.ok(SESSION_ROUNDS.includes(size));
    let session = createSession({ seed: 5, mode: 'all', rounds: size, pool });
    for (let i = 0; i < size; i += 1) {
      assert.equal(isSessionDone(session), false);
      session = nextRound(session, { pool }).session;
    }
    assert.equal(isSessionDone(session), true);
    assert.deepEqual(sessionProgress(session), { round: size, total: size, remaining: 0, done: true });
    assert.equal(nextRound(session, { pool }).round, null);
  }
  let endless = createSession({ seed: 5, mode: 'all', rounds: 0, pool });
  for (let i = 0; i < 200; i += 1) endless = nextRound(endless, { pool }).session;
  assert.equal(isSessionDone(endless), false);
  assert.equal(sessionProgress(endless).remaining, null);
  assert.throws(() => createSession({ seed: 1, mode: 'todo' }), TypeError);
  assert.throws(() => createSession({ seed: 1, rounds: -1 }), TypeError);
});

/* ------------------------------------------------------------- umbral -- */

test('el aviso de pasar de modo pide más de un 90 % en 10 respuestas', () => {
  let ten = emptyStats();
  for (let i = 0; i < 10; i += 1) ten = recordAnswer(ten, { pair: '1-1', answered: '1-1' });
  assert.equal(pairMastery(ten, '1-1').mastered, true);
  assert.equal(pairMastery(ten, '1-1').accuracy, 1);

  let nine = emptyStats();
  for (let i = 0; i < 10; i += 1) nine = recordAnswer(nine, { pair: '1-1', answered: i ? '1-1' : '2-2' });
  assert.equal(pairMastery(nine, '1-1').accuracy, 0.9);
  assert.equal(pairMastery(nine, '1-1').mastered, false, 'justo el 90 % no basta');
  assert.equal(MASTERY.minAnswers, 10);
  assert.equal(MASTERY.accuracy, 0.9);

  // Nine perfect answers are not ten: the screen must wait for the 10th.
  let short = emptyStats();
  for (let i = 0; i < 9; i += 1) short = recordAnswer(short, { pair: '1-1', answered: '1-1' });
  assert.equal(pairMastery(short, '1-1').mastered, false);

  // The whole mode: only the 4 easy pairs count, and 10 perfect answers are enough.
  const session = createSession({ seed: 2, mode: 'easy', rounds: 10, pool });
  let modeStats = emptyStats();
  for (const key of session.easyPairs) {
    modeStats = recordAnswer(modeStats, { pair: key, answered: key });
    modeStats = recordAnswer(modeStats, { pair: key, answered: key });
    modeStats = recordAnswer(modeStats, { pair: key, answered: key });
  }
  const hint = advanceHint(modeStats, session);
  assert.deepEqual(hint.pairs, session.easyPairs);
  assert.equal(hint.attempts, 12);
  assert.equal(hint.accuracy, 1);
  assert.equal(hint.mastered, true);
  assert.equal(hint.next, 'all');
  assert.equal(NEXT_MODE.easy, 'all');
  assert.equal(NEXT_MODE.all, 'weak');
  assert.equal(NEXT_MODE.weak, null);

  // A weak mode never suggests another mode, and an empty run suggests nothing.
  assert.equal(advanceHint(emptyStats(), createSession({ seed: 1, mode: 'weak', rounds: 10, pool })).next, null);
  assert.equal(modeMastery(emptyStats(), session.easyPairs).mastered, false);

  // Wrong answers there keep the mode from advancing.
  let mixed = modeStats;
  for (let i = 0; i < 3; i += 1) mixed = recordAnswer(mixed, { pair: session.easyPairs[0], answered: '4-4' });
  assert.equal(advanceHint(mixed, session).mastered, false, '12/15 no llega al 90 %');
});

test('las constantes públicas describen los modos y la parrilla', () => {
  assert.deepEqual(MODES, ['easy', 'all', 'weak']);
  assert.deepEqual(SESSION_ROUNDS, [10, 20, 0]);
  assert.deepEqual(REPEAT_DELAY, [3, 6]);
  assert.equal(PAIR_KEYS.length, 20);
  for (const first of [1, 2, 3, 4]) {
    for (const second of [1, 2, 3, 4, 0]) assert.ok(PAIR_KEYS.includes(`${first}-${second}`));
  }
});
