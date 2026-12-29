import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { speak, speakAndWait, speakAll, stopSpeaking, resetAudioCache, LINE_PAUSE_MS } from '../src/audio.js';

/** Fake <audio>: knows its duration and fires `ended` when the (mocked) clock says. */
class FakeAudio {
  constructor(src) {
    this.src = src;
    this.duration = FakeAudio.duration;
    this.listeners = {};
    this.paused = false;
    FakeAudio.instances.push(this);
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((other) => other !== fn);
  }
  emit(type) {
    for (const fn of this.listeners[type] ?? []) fn();
  }
  play() {
    FakeAudio.started.push(this.src.split('/').pop());
    if (FakeAudio.fails) {
      // A browser fires `error` before play() settles (offline, broken file).
      this.emit('error');
      return Promise.resolve();
    }
    if (FakeAudio.fireEnded && Number.isFinite(this.duration)) {
      const audio = this;
      setTimeout(() => audio.emit('ended'), this.duration * 1000);
    }
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}
FakeAudio.instances = [];
FakeAudio.started = [];
FakeAudio.duration = 3.94;
FakeAudio.fireEnded = true;
FakeAudio.fails = false;

function resetFakeAudio({ duration = 3.94, fireEnded = true, fails = false } = {}) {
  FakeAudio.instances = [];
  FakeAudio.started = [];
  FakeAudio.duration = duration;
  FakeAudio.fireEnded = fireEnded;
  FakeAudio.fails = fails;
}

/** Install fetch(index) + Audio + document.baseURI, as audio.test.mjs does. */
function installFiles(index) {
  globalThis.document = { baseURI: 'https://host/chino-app/' };
  globalThis.Audio = FakeAudio;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('audio/index.json')) return { ok: true, status: 200, json: async () => index };
    throw new Error(`unexpected fetch: ${url}`);
  };
}

/** Let the promise chain advance without moving the clock. */
async function flush() {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
}

afterEach(() => {
  delete globalThis.document;
  delete globalThis.Audio;
  globalThis.fetch = undefined;
  resetAudioCache();
  resetFakeAudio();
  mock.timers.reset();
});

const LINE_5 = '好！有面条吗？我很喜欢吃面条。';

test('speakAndWait espera al ended del mp3 (no resuelve al arrancar)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({ [LINE_5]: 'linea5.mp3' });

  let settled = false;
  const playing = speakAndWait(LINE_5).then(() => {
    settled = true;
  });
  await flush();
  assert.equal(FakeAudio.started.length, 1, 'el mp3 arranca');
  assert.equal(settled, false, 'speakAndWait no resuelve al arrancar');

  mock.timers.tick(2999);
  await flush();
  assert.equal(settled, false, 'a 3,0 s la linea sigue (el fallo original cortaba aquí)');

  mock.timers.tick(1000); // 3,94 s
  await flush();
  await playing;
  assert.equal(settled, true, 'resuelve al ended del mp3');
});

test('speakAll no empieza la linea 6 hasta que acaba la 5', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const lines = ['l1', 'l2', 'l3', 'l4', LINE_5, 'l6'];
  installFiles({ l1: 'l1.mp3', l2: 'l2.mp3', l3: 'l3.mp3', l4: 'l4.mp3', [LINE_5]: 'linea5.mp3', l6: 'l6.mp3' });
  let finished = null;
  const chain = speakAll(lines).then((ok) => {
    finished = ok;
  });
  await flush();
  assert.deepEqual(FakeAudio.started, ['l1.mp3'], 'solo arranca la primera');

  // 4 líneas cortas: 3,94 s de audio + 350 ms de pausa cada una.
  for (let i = 0; i < 4; i += 1) {
    mock.timers.tick(3940);
    await flush();
    mock.timers.tick(LINE_PAUSE_MS);
    await flush();
  }
  assert.deepEqual(FakeAudio.started, ['l1.mp3', 'l2.mp3', 'l3.mp3', 'l4.mp3', 'linea5.mp3'].concat([]));

  mock.timers.tick(3000);
  await flush();
  assert.deepEqual(FakeAudio.started.slice(-1), ['linea5.mp3'], 'a 3,0 s la linea 6 no empieza');

  mock.timers.tick(940); // 3,94 s: ended de la línea 5
  await flush();
  mock.timers.tick(LINE_PAUSE_MS);
  await flush();
  assert.deepEqual(FakeAudio.started.slice(-1), ['l6.mp3'], 'la linea 6 empieza después del ended de la 5');

  mock.timers.tick(3940);
  await flush();
  await chain;
  assert.equal(finished, true, 'la cadena termina sola');
});

test('parar cancela la cadena y el audio actual', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const lines = ['a', 'b', 'c'];
  installFiles(Object.fromEntries(lines.map((text) => [text, `${text}.mp3`])));

  let playing = true;
  const chain = speakAll(lines, { isPlaying: () => playing });
  await flush();
  assert.deepEqual(FakeAudio.started, ['a.mp3']);

  playing = false;
  stopSpeaking();
  assert.equal(FakeAudio.instances[0].paused, true, 'el audio actual se para');
  await flush();
  assert.equal(await chain, false, 'la cadena se cancela');
  assert.deepEqual(FakeAudio.started, ['a.mp3'], 'no arranca ninguna línea más');
});

test('parar durante el hueco cancela la tanda aunque se reinicie enseguida', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({ a: 'a.mp3', b: 'b.mp3' });
  const first = speakAll(['a', 'b']);
  await flush();
  mock.timers.tick(3940);
  await flush();
  stopSpeaking();
  const restart = speakAll(['a', 'b']);
  await flush();
  mock.timers.tick(LINE_PAUSE_MS);
  await flush();
  assert.deepEqual(FakeAudio.started, ['a.mp3', 'a.mp3']);
  assert.equal(await first, false);
  stopSpeaking();
  assert.equal(await restart, false);
});

test('una línea suelta corta la tanda sin que esta vuelva a arrancar', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({ a: 'a.mp3', b: 'b.mp3', c: 'c.mp3' });
  const chain = speakAll(['a', 'b']);
  await flush();
  await speak('c');
  await flush();
  mock.timers.tick(LINE_PAUSE_MS);
  await flush();
  assert.deepEqual(FakeAudio.started, ['a.mp3', 'c.mp3']);
  assert.equal(await chain, false);
});

test('parar con el índice pendiente no deja arrancar el archivo después', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({});
  let load;
  globalThis.fetch = () => new Promise((resolve) => { load = resolve; });
  const chain = speakAll(['a']);
  await flush();
  stopSpeaking();
  load({ ok: true, json: async () => ({ a: 'a.mp3' }) });
  await flush();
  assert.deepEqual(FakeAudio.started, []);
  assert.equal(await chain, false);
});

test('se oye hasta onend cuando no hay MP3', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({});
  let utterance;
  globalThis.SpeechSynthesisUtterance = class {};
  globalThis.speechSynthesis = { cancel() {}, speak(u) { utterance = u; } };
  try {
    let ended = false;
    const result = speakAndWait('a').then(() => { ended = true; });
    await flush();
    assert.equal(ended, false);
    utterance.onend();
    await result;
    assert.equal(ended, true);
  } finally {
    delete globalThis.speechSynthesis;
    delete globalThis.SpeechSynthesisUtterance;
  }
});

test('tope de seguridad: sin duración conocida resuelve a los 8 s', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  resetFakeAudio({ duration: Number.NaN, fireEnded: false });
  installFiles({ hola: 'hola.mp3' });

  let settled = false;
  const playing = speakAndWait('hola').then(() => {
    settled = true;
  });
  await flush();
  mock.timers.tick(7999);
  await flush();
  assert.equal(settled, false);
  mock.timers.tick(2);
  await flush();
  await playing;
  assert.equal(settled, true, 'el tope de 8 s libera la cadena');
});

test('speak() sigue siendo dispara y olvida', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  installFiles({ hola: 'hola.mp3' });
  const result = await speak('hola');
  assert.deepEqual(result, { ok: true });
});

test('un mp3 que falla cae a la voz del navegador, también en la cadena (hallazgo 4)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  resetFakeAudio({ fails: true });
  installFiles({ a: 'a.mp3', b: 'b.mp3' });
  const spoken = [];
  let utterance;
  globalThis.SpeechSynthesisUtterance = class {};
  globalThis.speechSynthesis = { cancel() {}, speak(u) { spoken.push(u.text); utterance = u; } };
  try {
    // speakAll (Diálogos / Leer): the chain must not "play" the broken file in
    // 0 ms; it speaks the text and waits for that voice to end.
    let finished = null;
    const chain = speakAll(['a', 'b']).then((ok) => { finished = ok; });
    await flush();
    assert.deepEqual(FakeAudio.started, ['a.mp3'], 'intenta el mp3 primero');
    assert.equal(spoken.length, 1, 'la voz del navegador sustituye al mp3 roto');
    assert.equal(finished, null, 'la cadena sigue sonando, no termina en 0 ms');

    utterance.onend();
    await flush();
    mock.timers.tick(LINE_PAUSE_MS);
    await flush();
    assert.equal(spoken.length, 2, 'la segunda línea también se habla');
    utterance.onend();
    await flush();
    await chain;
    assert.equal(finished, true);
  } finally {
    delete globalThis.speechSynthesis;
    delete globalThis.SpeechSynthesisUtterance;
  }
});
