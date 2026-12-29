/**
 * tone-trainer.test.mjs — the pure side of the per-syllable tone trainer.
 *
 * No DOM: readings, pinyin tone marks, the word pool, the session, the
 * syllable-by-syllable grading and the stats (including the version-1
 * migration) are all pinned here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeRng } from '../src/learn/exam-gen.js';
import { shuffle } from '../src/random.js';
import {
  PAIR_KEYS, TONE_KEYS, MODES, SESSION_ROUNDS, REPEAT_DELAY, MAX_SYLLABLES, VERSION,
  parseSyllables, wordSyllables, toneMark, columnTones, columnsOf,
  tonelessPinyin, tonedPinyin, sandhiNotes, pairKeyOfTones,
  buildPool,
  createSession, isSessionDone,
  nextRound, answerRound, scheduleRepeat, roundOfWord,
  emptyStats, normalizeStats, recordAnswer, recordRound, accuracyOf, topConfusion,
  toneRows, positionRows, topToneConfusions, pairTotals, parseConfusionKey,
  STATS_KEY, STATS_STORE, AMBIGUOUS_NEUTRAL,
} from '../src/learn/tone-trainer-gen.js';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const audioIndex = read('../public/audio/index.json');
const levelItems = (levels) => levels.flatMap((level) =>
  read(`../public/data/hsk/${level}.json`).items.map((item) => ({ ...item, level })));

const items13 = levelItems([1, 2, 3]);
const items46 = levelItems([4, 5, 6]);
const pool = buildPool(items13, { audioIndex, ttsAvailable: true });

/** Rounds of a seeded session for `count` rounds. */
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

/* --------------------------------------------------------------- lectura -- */

test('las sílabas se parten aunque el HSK no ponga espacios, y el neutro sin número es 0', () => {
  assert.deepEqual(parseSyllables('Bei3jing1'), [{ text: 'bei', tone: 3 }, { text: 'jing', tone: 1 }]);
  assert.deepEqual(parseSyllables('ba4ba5'), [{ text: 'ba', tone: 4 }, { text: 'ba', tone: 0 }]);
  assert.deepEqual(parseSyllables('bei1zi'), [{ text: 'bei', tone: 1 }, { text: 'zi', tone: 0 }]);
  assert.deepEqual(parseSyllables('gong1gong4 qi4che1'), [
    { text: 'gong', tone: 1 }, { text: 'gong', tone: 4 }, { text: 'qi', tone: 4 }, { text: 'che', tone: 1 },
  ]);
  assert.deepEqual(parseSyllables('nv3'), [{ text: 'nü', tone: 3 }], 'v = ü');
  assert.deepEqual(parseSyllables('nu:3'), [{ text: 'nü', tone: 3 }], 'u: = ü');
  assert.equal(MAX_SYLLABLES, 4);
  assert.deepEqual(parseSyllables('wo3 men5 hao3 ma5 le5'), [], 'cinco sílabas fuera');
  assert.deepEqual(parseSyllables('na3r5'), [], 'erhua fuera');
  assert.deepEqual(parseSyllables('chang2, zhang3'), [], 'dos lecturas fuera');
  assert.deepEqual(parseSyllables('ni hao'), [], 'sin ningún tono no es una lectura');
  assert.deepEqual(parseSyllables(''), []);
  assert.deepEqual(parseSyllables(null), []);
  assert.deepEqual(pairKeyOfTones(parseSyllables('ni3 hao3').map((syllable) => syllable.tone)), '3-3');
  assert.deepEqual(pairKeyOfTones([2, 0]), '2-0');
  assert.equal(pairKeyOfTones([3]), null);
});

test('las marcas de tono caen en la vocal correcta (a/e/ou/última) y ü lleva diéresis', () => {
  assert.deepEqual([1, 2, 3, 4, 0].map((tone) => toneMark('jue', tone)), ['juē', 'jué', 'juě', 'juè', 'jue']);
  assert.deepEqual([1, 2, 3, 4].map((tone) => toneMark('liu', tone)), ['liū', 'liú', 'liǔ', 'liù']);
  assert.deepEqual([1, 2, 3, 4].map((tone) => toneMark('gui', tone)), ['guī', 'guí', 'guǐ', 'guì']);
  assert.deepEqual([1, 2, 3, 4].map((tone) => toneMark('zhuang', tone)), ['zhuāng', 'zhuáng', 'zhuǎng', 'zhuàng']);
  assert.deepEqual([1, 2, 3, 4].map((tone) => toneMark('xue', tone)), ['xuē', 'xué', 'xuě', 'xuè']);
  assert.deepEqual([1, 2, 3, 4].map((tone) => toneMark('lv', tone)), ['lǖ', 'lǘ', 'lǚ', 'lǜ']);
  assert.equal(toneMark('shang', 4), 'shàng', 'la a manda sobre la u');
  assert.equal(toneMark('tou', 2), 'tóu', 'ou se marca en la o');
  assert.equal(toneMark('ma', 5), 'ma', '5 también es neutro');
  assert.equal(toneMark('', 2), '');
});

test('la respuesta es el tono de diccionario: 一 yī, 不 bù, y 3+3 sigue siendo 3-3', () => {
  const tones = (hanzi, pinyinNumeric) => wordSyllables({ hanzi, pinyinNumeric })?.map((s) => s.tone);
  assert.deepEqual(tones('一起', 'yi4qi3'), [1, 3], 'junto se dice yì, el diccionario dice yī');
  assert.deepEqual(tones('一样', 'yi2yang4'), [1, 4]);
  assert.deepEqual(tones('一定', 'yi2ding4'), [1, 4]);
  assert.deepEqual(tones('第一', 'di4yi1'), [4, 1]);
  assert.deepEqual(tones('不客气', 'bu2 ke4qi5'), [4, 4, 0], 'bú delante de 4.º se queda en bù');
  assert.deepEqual(tones('对不起', 'dui4bu5qi3'), [4, 0, 3], 'aquí 不 sí es neutro');
  assert.deepEqual(tones('你好', 'ni3 hao3'), [3, 3], 'el sandhi no cambia la respuesta');
  assert.deepEqual(tones('水果', 'shui3guo3'), [3, 3]);
  assert.equal(tonedPinyin(wordSyllables({ hanzi: '一起', pinyinNumeric: 'yi4qi3' })), 'yī qǐ');
  assert.deepEqual(sandhiNotes(wordSyllables({ hanzi: '一起', pinyinNumeric: 'yi4qi3' })), ['yi']);
  assert.deepEqual(sandhiNotes(wordSyllables({ hanzi: '你好', pinyinNumeric: 'ni3 hao3' })), ['33']);
  assert.deepEqual(sandhiNotes(wordSyllables({ hanzi: '咖啡', pinyinNumeric: 'ka1fei1' })), []);
  // Rechazos: neutro en la primera sílaba, una sílaba neutra sola y sílabas que
  // no cuadran con los hanzi.
  assert.equal(wordSyllables({ hanzi: '的', pinyinNumeric: 'de5' }), null);
  assert.equal(wordSyllables({ hanzi: '哪儿', pinyinNumeric: 'na3r5' }), null);
  assert.equal(wordSyllables({ hanzi: '北京', pinyinNumeric: 'bei3' }), null, 'dos hanzi, una sílaba');
  assert.equal(wordSyllables({ hanzi: '长', pinyinNumeric: 'chang2, zhang3' }), null);
});

/**
 * Contrastado a mano con el diccionario (CC-CEDICT / HSK): 30 palabras, sus
 * tonos de diccionario y su pinyin con marcas. El neutro del HSK (xie5, sheng5)
 * se queda neutro; 一 y 不 se devuelven a su tono de diccionario.
 */
test('muestra de 30 palabras: los tonos coinciden con el diccionario', () => {
  const sample = {
    谢谢: '4-0', 北京: '3-1', 中国: '1-2', 朋友: '2-0', 老师: '3-1', 学生: '2-0',
    学校: '2-4', 医院: '1-4', 电脑: '4-3', 电视: '4-4', 米饭: '3-4', 面条: '4-2',
    咖啡: '1-1', 出租车: '1-1-1', 公共汽车: '1-4-4-1', 电子邮件: '4-3-2-4',
    一起: '1-3', 一定: '1-4', 一样: '1-4', 不客气: '4-4-0', 对不起: '4-0-3',
    没关系: '2-1-0', 怎么样: '3-0-4', 漂亮: '4-0', 认识: '4-0', 什么: '2-0',
    名字: '2-0', 时候: '2-0', 水果: '3-3', 睡觉: '4-4',
  };
  const pinyin = { 谢谢: 'xiè xie', 北京: 'běi jīng', 一起: 'yī qǐ', 不客气: 'bù kè qi', 公共汽车: 'gōng gòng qì chē' };
  let checked = 0;
  for (const [hanzi, tones] of Object.entries(sample)) {
    const word = pool.words.find((entry) => entry.hanzi === hanzi);
    assert.ok(word, `${hanzi} falta en el pool`);
    assert.equal(word.tones.join('-'), tones, `${hanzi}: ${word.pinyin}`);
    assert.equal(word.pair, tones.split('-').slice(0, 2).join('-'));
    if (pinyin[hanzi]) assert.equal(word.pinyin, pinyin[hanzi]);
    checked += 1;
  }
  assert.equal(checked, 30);
  for (const hanzi of AMBIGUOUS_NEUTRAL) {
    if (pool.words.some((word) => word.hanzi === hanzi)) assert.fail(`${hanzi} tiene dos lecturas y no debe entrar`);
  }
});

/* ------------------------------------------------------------------ pool -- */

test('el pool tiene de 1 a 4 sílabas con audio, y el HSK 4-6 solo entra con fichero', () => {
  const withSyllables = (count) => pool.words.filter((word) => word.tones.length === count);
  assert.ok(pool.words.length > 500);
  for (const count of [1, 2, 3, 4]) assert.ok(withSyllables(count).length > 0, `${count} sílabas`);
  assert.equal(withSyllables(4).length, 2, 'HSK 1-3 solo tiene dos palabras de cuatro sílabas');
  for (const word of pool.words) {
    assert.equal(word.tones.length, [...word.hanzi].length, `${word.hanzi}: una columna por sílaba`);
    assert.ok(word.tones.every((tone) => tone >= 0 && tone <= 4));
    assert.ok(word.tones[0] > 0, `${word.hanzi} no empieza con neutro`);
    assert.ok(word.pinyin && word.toneless && !/[0-9]/.test(word.toneless));
    assert.ok(audioIndex[word.hanzi] || word.level <= 3, `${word.hanzi} sin audio ni TTS`);
    assert.equal(word.pair, word.tones.length >= 2 ? `${word.tones[0]}-${word.tones[1]}` : null);
  }
  assert.equal(new Set(pool.words.map((word) => word.hanzi)).size, pool.words.length, 'sin duplicados');
  assert.equal(new Set(pool.words.map((word) => word.pair).filter(Boolean)).size, 20, 'los 20 pares tienen palabras');

  const ttsOnly = buildPool([...items13, ...items46], { ttsAvailable: true });
  assert.equal(ttsOnly.words.length, pool.words.length, 'HSK 4-6 nunca entra solo con TTS');
  const withAudio = buildPool([...items13, ...items46], { audioIndex, ttsAvailable: true });
  assert.ok(withAudio.words.length > pool.words.length);
  for (const word of withAudio.words.filter((entry) => entry.level > 3)) assert.ok(audioIndex[word.hanzi]);

  const predicate = buildPool(items13, { hasAudio: (hanzi) => hanzi === '爱' });
  assert.deepEqual(predicate.words.map((word) => word.hanzi), ['爱']);
});

test('las columnas son una por sílaba: 4 arriba y 4 + neutro desde la segunda', () => {
  assert.deepEqual(columnTones(0), [1, 2, 3, 4]);
  assert.deepEqual(columnTones(1), [1, 2, 3, 4, 0]);
  assert.deepEqual(columnTones(3), [1, 2, 3, 4, 0]);
  const word = pool.words.find((entry) => entry.hanzi === '公共汽车');
  const columns = columnsOf(word.syllables);
  assert.equal(columns.length, 4, 'cuatro columnas');
  assert.deepEqual(columns[0].map((option) => option.display), ['gōng', 'góng', 'gǒng', 'gòng']);
  assert.deepEqual(columns[1].map((option) => option.display), ['gōng', 'góng', 'gǒng', 'gòng', 'gong']);
  assert.equal(columns[3][0].display, 'chē');
  assert.deepEqual(tonelessPinyin(word.syllables), 'gong gong qi che');
  assert.deepEqual(word.syllables.map((syllable) => toneMark(syllable.text, syllable.tone)), ['gōng', 'gòng', 'qì', 'chē']);
  // Una palabra de una sílaba: una sola columna, sin neutro.
  const one = pool.words.find((entry) => entry.tones.length === 1);
  assert.equal(columnsOf(one.syllables).length, 1);
  assert.equal(columnsOf(one.syllables)[0].length, 4);
});

/* --------------------------------------------------------------- sesión -- */

test('el generador con semilla es determinista y cambia con la semilla', () => {
  const a = makeRng(7);
  const b = makeRng(7);
  const first = Array.from({ length: 20 }, () => a());
  assert.deepEqual(first, Array.from({ length: 20 }, () => b()));
  assert.notDeepEqual(first, Array.from({ length: 20 }, () => makeRng(8)()));
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], makeRng(3)), shuffle([1, 2, 3, 4, 5], makeRng(3)));
  assert.deepEqual(MODES, ['hanzi', 'ear']);

  const run = (seed) => sessionRounds(createSession({ seed, mode: 'hanzi', rounds: 30 }), { pool }, 30);
  const one = run(42);
  assert.equal(one.rounds.length, 30);
  assert.deepEqual(one.rounds, run(42).rounds);
  assert.notDeepEqual(run(43).rounds.map((round) => round.hanzi), one.rounds.map((round) => round.hanzi));
});

test('una sesión termina a las 10 o 20 rondas y sigue abierta sin límite', () => {
  for (const size of [10, 20]) {
    assert.ok(SESSION_ROUNDS.includes(size));
    let session = createSession({ seed: 5, mode: 'hanzi', rounds: size });
    for (let i = 0; i < size; i += 1) {
      assert.equal(isSessionDone(session), false);
      session = nextRound(session, { pool }).session;
    }
    assert.equal(isSessionDone(session), true);
    assert.equal(nextRound(session, { pool }).round, null);
  }
  let endless = createSession({ seed: 5, mode: 'ear', rounds: 0 });
  for (let i = 0; i < 200; i += 1) endless = nextRound(endless, { pool }).session;
  assert.equal(isSessionDone(endless), false);
  assert.throws(() => createSession({ seed: 1, mode: 'easy' }), TypeError);
  assert.throws(() => createSession({ seed: 1, rounds: -1 }), TypeError);
  assert.throws(() => nextRound(createSession({ seed: 1 }), { pool: { words: [] } }), Error);
  assert.equal(VERSION, 2);
});

test('dos rondas seguidas no repiten la misma palabra si el pool tiene más', () => {
  let session = createSession({ seed: 11, mode: 'hanzi', rounds: 0 });
  const rounds = sessionRounds(session, { pool }, 60).rounds;
  for (let i = 1; i < rounds.length; i += 1) {
    assert.notEqual(rounds[i].hanzi, rounds[i - 1].hanzi);
  }
});

function roundFor(hanzi, index = 0) {
  const word = pool.words.find((entry) => entry.hanzi === hanzi);
  return roundOfWord(word, { index });
}

test('la comprobación es sílaba a sílaba, y fallar alguna encola la palabra 3-6 rondas después', () => {
  const round = roundFor('北京'); // 3-1
  assert.deepEqual(round.tones, [3, 1]);
  const allRight = answerRound(createSession({ seed: 1, rounds: 0 }), round, [3, 1], { stats: emptyStats() });
  assert.equal(allRight.correct, true);
  assert.deepEqual(allRight.perSyllable, [true, true]);
  assert.equal(allRight.session.queue.length, 0, 'un acierto no encola repeticiones');

  const half = answerRound(createSession({ seed: 1, rounds: 0 }), round, [3, 2], { stats: emptyStats() });
  assert.equal(half.correct, false, 'una sílaba mal ya es un fallo');
  assert.deepEqual(half.perSyllable, [true, false]);
  assert.equal(half.session.queue.length, 1, 'la palabra vuelve');
  const due = half.session.queue[0].dueRound;
  assert.ok(due - round.index >= REPEAT_DELAY[0] && due - round.index <= REPEAT_DELAY[1]);

  const skipped = answerRound(createSession({ seed: 1, rounds: 0 }), round, [null, null], { stats: emptyStats() });
  assert.equal(skipped.correct, false);
  assert.deepEqual(skipped.perSyllable, [false, false]);
  assert.deepEqual(skipped.picks, [null, null]);

  // La cola se sirve en la ronda debida y se vacía.
  let session = half.session;
  let served = null;
  for (let i = 1; i <= REPEAT_DELAY[1] + 1; i += 1) {
    const step = nextRound(session, { pool });
    session = step.session;
    if (step.round.index === due) served = step.round;
  }
  assert.ok(served, 'la ronda que toca llega');
  assert.equal(served.hanzi, '北京');
  assert.equal(served.review, true);
  assert.equal(session.queue.length, 0);

  const twice = scheduleRepeat(scheduleRepeat(createSession({ seed: 1, rounds: 0 }), round), round);
  assert.equal(twice.queue.length, 1, 'fallar dos veces no duplica la entrada');
});

/* ---------------------------------------------------------------- stats -- */

test('cada respuesta actualiza el par, el tono, la posición y la confusión', () => {
  const before = emptyStats();
  const snapshot = JSON.stringify(before);
  // 北京 (3-1) answered 3 + 2: the pair right syllable 1, wrong syllable 2.
  const after = recordRound(before, roundFor('北京'), [3, 2]);
  assert.equal(JSON.stringify(before), snapshot, 'el estado de entrada no se toca');
  assert.equal(TONE_KEYS.length, 5);
  assert.equal(after.pairs['3-1'].attempts, 1);
  assert.equal(after.pairs['3-1'].correct, 0, 'el par cuenta como fallo');
  assert.deepEqual(after.pairs['3-1'].confusions, { '3-2': 1 });
  assert.deepEqual(after.tones['3'], { attempts: 1, correct: 1 });
  assert.deepEqual(after.tones['1'], { attempts: 1, correct: 0 });
  assert.deepEqual(after.positions['1'], { attempts: 1, correct: 1 });
  assert.deepEqual(after.positions['2'], { attempts: 1, correct: 0 });
  assert.deepEqual(after.confusions, { '1>2': 1 });

  // Three syllables: positions 1-3 and three tone entries; the pair is 1-2.
  const three = recordRound(after, roundFor('不客气'), [4, 4, 0]);
  assert.deepEqual(three.positions['3'], { attempts: 1, correct: 1 });
  assert.deepEqual(three.tones['0'], { attempts: 1, correct: 1 });
  assert.equal(three.pairs['4-4'].attempts, 1, 'el par son las dos primeras sílabas');
  assert.equal(three.pairs['4-4'].correct, 1);
  assert.equal(three.tones['4'].attempts, 2, 'un tono cuenta una vez por sílaba');
  assert.equal(three.positions['1'].attempts, 2);

  // One syllable: no pair, but tone and position do count.
  const one = recordRound(three, roundFor('爱'), [4]);
  assert.equal(one.pairs['4-4'].attempts, 1, 'una sílaba no toca el mapa de pares');
  assert.equal(one.positions['1'].attempts, 3);

  // JSON-safe.
  assert.deepEqual(JSON.parse(JSON.stringify(one)), one);
  assert.deepEqual(structuredClone(one), one);
  assert.equal(Object.keys(one.pairs).length, 20);
});

test('la migración conserva los datos del formato anterior (solo pares)', () => {
  const old = {
    version: 1,
    pairs: {
      '2-3': { attempts: 4, correct: 3, confusions: { '3-3': 1 } },
      '1-1': { attempts: 2, correct: 2, confusions: {} },
      nope: { attempts: 9, correct: 9, confusions: {} },
    },
  };
  const migrated = normalizeStats(old);
  assert.equal(migrated.version, VERSION);
  assert.deepEqual(migrated.pairs['2-3'], { attempts: 4, correct: 3, confusions: { '3-3': 1 } });
  assert.deepEqual(migrated.pairs['1-1'], { attempts: 2, correct: 2, confusions: {} });
  assert.equal(Object.keys(migrated.pairs).length, 20);
  assert.deepEqual(migrated.pairs['4-4'], { attempts: 0, correct: 0, confusions: {} });
  for (const key of TONE_KEYS) assert.deepEqual(migrated.tones[key], { attempts: 0, correct: 0 });
  for (const key of ['1', '2', '3', '4']) assert.deepEqual(migrated.positions[key], { attempts: 0, correct: 0 });
  assert.deepEqual(migrated.confusions, {});
  assert.deepEqual(pairTotals(migrated), { answers: 6, correct: 5, accuracy: 5 / 6 });

  // Un blob corrupto no puede romper la pantalla.
  const repaired = normalizeStats({
    pairs: { '2-3': { attempts: 4, correct: 9, confusions: { '9-9': 3, '3-3': 2.7 } } },
    tones: { 2: { attempts: 3, correct: 4 }, 9: { attempts: 1, correct: 1 } },
    positions: { 2: { attempts: 2, correct: 1 } },
    confusions: { '3>2': 2, '2>2': 5, 'x': 1 },
  });
  assert.equal(repaired.pairs['2-3'].correct, 4, 'aciertos nunca > intentos');
  assert.deepEqual(repaired.pairs['2-3'].confusions, { '3-3': 2 });
  assert.deepEqual(repaired.tones['2'], { attempts: 3, correct: 3 });
  assert.deepEqual(repaired.tones['9'], undefined);
  assert.deepEqual(repaired.positions['2'], { attempts: 2, correct: 1 });
  assert.deepEqual(repaired.confusions, { '3>2': 2 });
  assert.equal(parseConfusionKey('2>2'), null);
  assert.deepEqual(normalizeStats(null), emptyStats());
  assert.throws(() => recordAnswer(emptyStats(), { pair: '9-9' }), TypeError);
});

test('los resúmenes por tono, posición y confusión salen ordenados', () => {
  let stats = emptyStats();
  stats = recordRound(stats, roundFor('北京'), [3, 2]);
  stats = recordRound(stats, roundFor('北京'), [3, 2]);
  stats = recordRound(stats, roundFor('一起'), [3, 3]);
  stats = recordRound(stats, roundFor('一起'), [1, 3]);
  const tones = toneRows(stats);
  assert.deepEqual(tones.map((row) => row.key), TONE_KEYS);
  assert.deepEqual(tones.find((row) => row.key === '3'), { key: '3', attempts: 4, correct: 4, accuracy: 1 });
  assert.deepEqual(tones.find((row) => row.key === '1'), { key: '1', attempts: 4, correct: 1, accuracy: 0.25 });
  const positions = positionRows(stats);
  assert.equal(positions.length, 4);
  assert.deepEqual(positions[0], { key: '1', attempts: 4, correct: 3, accuracy: 0.75 });
  assert.deepEqual(topToneConfusions(stats), [
    { correct: 1, answered: 2, count: 2 },
    { correct: 1, answered: 3, count: 1 },
  ]);
  const empty = topToneConfusions(emptyStats());
  assert.deepEqual(empty, []);
  assert.equal(accuracyOf({ attempts: 0, correct: 0 }), null);
  assert.equal(accuracyOf({ attempts: 4, correct: 1 }), 0.25);
  assert.deepEqual(topConfusion({ pairs: { '2-3': { attempts: 1, correct: 0, confusions: { '3-3': 2 } } } }, '2-3'), { pair: '3-3', count: 2 });
});

test('las constantes públicas describen el juego', () => {
  assert.deepEqual(SESSION_ROUNDS, [10, 20, 0]);
  assert.deepEqual(REPEAT_DELAY, [3, 6]);
  assert.equal(PAIR_KEYS.length, 20);
  assert.equal(TONE_KEYS.join(''), '12340');
  assert.equal(STATS_STORE, 'progress');
  assert.equal(STATS_KEY, 'tone-trainer');
});
