/**
 * audio.js — speak() using the app's own pre-generated Mandarin files, with the
 * browser's speechSynthesis as fallback.
 *
 * No UI, no strings: callers translate `reason` themselves with t().
 * Every path resolves (never throws) so callers can degrade gracefully.
 *
 * Order:
 *   1. the exact `text` in `public/audio/index.json`  -> play `<hash>.mp3`
 *   2. a text not in the index (or a file that fails) -> speechSynthesis, as before
 *
 * `canSpeak(text)` answers "would speak() be heard?" (own file or browser
 * voice) for screens that must not offer a question nobody can hear.
 *
 * The index URL is always resolved against `document.baseURI`, so the app also
 * works from a GitHub Pages subdirectory (`/chino-app/`), never a hard-coded
 * '/audio/...'. The index is fetched lazily on the first speak and cached for
 * the session; a failed load is not cached, so it retries next time.
 *
 * Globals are read lazily (at call time), never at module load, so the
 * module is testable with mocks and harmless in a non-browser environment.
 */

const DEFAULT_LANG = 'zh-CN';
/** The default voice's index keys are the plain text; any other voice is
 *  prefixed as `<voice>:<text>` (see docs/AUDIO.md, the dialogues' speaker B). */
const DEFAULT_VOICE = 'a';

/** Pause between chained lines in speakAll(), in ms. */
export const LINE_PAUSE_MS = 350;
/** Extra slack over the file's own duration before giving up waiting for `ended`. */
const WAIT_MARGIN_MS = 1500;
/** Safety cap while the file's duration is still unknown. */
const WAIT_FALLBACK_MS = 8000;

/** The <audio> element currently playing, so a new speak() can cancel it. */
let currentAudio = null;
/** Releases of the pending speakAndWait() waits, so stopSpeaking() frees them now. */
const waiters = new Set();
/** A new request (or stop) invalidates all work left by the old one. */
let playbackId = 0;
/** Lazily loaded `{ text -> file }` index (a Promise, or null when not tried). */
let indexPromise = null;
/** The resolved index (sync snapshot for hasAudio/canSpeak), or null. */
let indexValue = null;

/** True when the browser can speak. */
export function isTtsAvailable() {
  const synth = globalThis.speechSynthesis;
  return Boolean(
    synth &&
      typeof synth.speak === 'function' &&
      typeof globalThis.SpeechSynthesisUtterance === 'function'
  );
}

/**
 * URL of `audio/index.json`, resolved against the page's base so the same build
 * works at `/` and under a sub-path. Falls back to a bare relative name in a
 * non-browser environment (Node tests inject document/fetch themselves).
 */
function indexUrl() {
  const base =
    (typeof document !== 'undefined' && document.baseURI) || globalThis.location?.href || null;
  return base ? new URL('audio/index.json', base).href : 'audio/index.json';
}

/**
 * Lazily fetch and cache the index. Resolves to the `{ text -> file }` map, or
 * to null when it cannot be loaded (no fetch, bad URL, 404, broken JSON) — the
 * caller then falls back to TTS. Failures are not cached.
 */
function loadIndex() {
  if (!indexPromise) {
    if (typeof globalThis.fetch !== 'function') return Promise.resolve(null);
    indexPromise = Promise.resolve()
      .then(() => globalThis.fetch(indexUrl()))
      .then((res) => (res && res.ok === false ? null : res.json()))
      .catch(() => null);
    indexPromise.then((index) => {
      indexValue = index && typeof index === 'object' ? index : null;
      if (!index) indexPromise = null; // retry on the next speak
    });
  }
  return indexPromise;
}

/**
 * True when `text` has a pre-generated file in the index already in cache.
 * Sync on purpose: a screen asks this while building questions.
 */
export function hasAudio(text) {
  const value = text == null ? '' : String(text);
  return Boolean(value.trim() && indexValue && Object.prototype.hasOwnProperty.call(indexValue, value));
}

/** True when speak(text) can be heard: the app's own file, or the browser voice. */
export function canSpeak(text) {
  return hasAudio(text) || isTtsAvailable();
}

/** Load the index (resolves `{}` when it cannot be loaded) so canSpeak() knows. */
export async function loadAudioIndex() {
  return (await loadIndex()) ?? {};
}

/** Stop whatever file is playing. */
function stopAudio() {
  if (!currentAudio) return;
  try {
    currentAudio.pause();
  } catch {
    /* ignore */
  }
  currentAudio = null;
}

/**
 * Stop the current file, any queued utterance and every speakAndWait() wait,
 * so a chained playback (speakAll) ends now. Fire-and-forget speak() is unaffected.
 */
export function stopSpeaking() {
  playbackId += 1;
  stopAudio();
  try {
    globalThis.speechSynthesis?.cancel?.();
  } catch {
    /* ignore */
  }
  for (const release of [...waiters]) release();
}

/**
 * Resolve when `audio` stops, with the reason: 'ended' | 'error' | 'abort' |
 * 'stopped' (stopSpeaking) | 'timeout' (the safety cap). The caller decides
 * whether a reason means "this file did play".
 */
function waitForAudioEnd(audio, cleanup) {
  return new Promise((resolve) => {
    let timer = null;
    const cap = () =>
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration * 1000 + WAIT_MARGIN_MS
        : WAIT_FALLBACK_MS;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (currentAudio === audio) stopAudio();
        done('timeout');
      }, cap());
    };
    function done(reason = 'stopped') {
      if (timer) clearTimeout(timer);
      timer = null;
      waiters.delete(done);
      audio.removeEventListener?.('ended', onEnded);
      audio.removeEventListener?.('error', onError);
      audio.removeEventListener?.('abort', onAbort);
      audio.removeEventListener?.('loadedmetadata', arm);
      resolve(reason);
    }
    function onEnded() { done('ended'); }
    function onError() { done('error'); }
    function onAbort() { done('abort'); }
    audio.addEventListener?.('ended', onEnded);
    audio.addEventListener?.('error', onError);
    audio.addEventListener?.('abort', onAbort);
    audio.addEventListener?.('loadedmetadata', arm); // the duration may arrive late
    waiters.add(done);
    cleanup(done);
    arm();
  });
}

/**
 * Try the pre-generated file for `text`.
 *
 * @returns {Promise<HTMLAudioElement | null>} null means "no file, use TTS".
 */
async function speakFile(text, rate, voice, wait, id) {
  if (typeof globalThis.Audio !== 'function') return null;
  const index = await loadIndex();
  if (id !== playbackId) return null;
  const key = voice && voice !== DEFAULT_VOICE ? `${voice}:${text}` : text;
  const file = index && index[key];
  if (!file) return null;

  let audio;
  try {
    audio = new globalThis.Audio(new URL(file, indexUrl()).href);
    if (typeof rate === 'number') {
      try {
        audio.playbackRate = rate;
      } catch {
        /* element without playbackRate: ignore the speed */
      }
    }
  } catch {
    return null;
  }
  let release;
  let reason = 'started';
  try {
    stopAudio();
    currentAudio = audio;
    const end = wait ? waitForAudioEnd(audio, (done) => { release = done; }) : null;
    const started = Promise.resolve(audio.play());
    if (end) reason = await Promise.race([end, started.then(() => end)]);
    else await started;
  } catch {
    release?.();
    if (currentAudio === audio) stopAudio();
    return null;
  }
  if (reason === 'error') {
    // The file never sounded (offline, broken mp3): fall back to the browser
    // voice, exactly like a text that has no file at all (hallazgo 4).
    if (currentAudio === audio) stopAudio();
    return null;
  }
  return audio;
}

/** The original speechSynthesis path. `wait` resolves on end instead of on queue. */
function speakTts(value, lang, rate, wait) {
  return new Promise((resolve) => {
    if (!isTtsAvailable()) return resolve({ ok: false, reason: 'unsupported' });
    let timer = null;
    const done = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      waiters.delete(done);
      resolve({ ok: true });
    };
    try {
      const synth = globalThis.speechSynthesis;
      const utterance = new globalThis.SpeechSynthesisUtterance(value);
      const voice = pickVoice(lang);
      if (voice) utterance.voice = voice;
      utterance.lang = lang;
      if (typeof rate === 'number') utterance.rate = rate;
      if (wait) {
        utterance.onend = done;
        utterance.onerror = done;
        waiters.add(done);
        timer = setTimeout(() => {
          try {
            synth.cancel();
          } catch {
            /* ignore */
          }
          done();
        }, WAIT_FALLBACK_MS);
      }
      synth.speak(utterance);
      if (!wait) resolve({ ok: true });
    } catch {
      if (timer) clearTimeout(timer);
      waiters.delete(done);
      resolve({ ok: false, reason: 'error' });
    }
  });
}

/**
 * Speak `text`: the pre-generated file when the index has it, else the browser
 * voice. Same signature and same result shape as before. Resolves once the
 * audio starts (fire and forget); use speakAndWait() to hear a whole line.
 *
 * @param {string} text
 * @param {{lang?: string, rate?: number, voice?: string}} [opts]
 * @returns {Promise<{ok: true} | {ok: false, reason: 'unsupported'|'empty'|'error'}>}
 *          Resolves once the audio starts (or the utterance is queued).
 *          Never rejects, never throws.
 */
export function speak(text, opts = {}) {
  return runSpeak(text, opts, false);
}

/** Same as speak(), but resolves when the audio really ends (or `stopSpeaking()`). */
export function speakAndWait(text, opts = {}) {
  return runSpeak(text, opts, true);
}

async function runSpeak(text, { lang = DEFAULT_LANG, rate, voice } = {}, wait, id) {
  const value = text == null ? '' : String(text);
  if (!value.trim()) return { ok: false, reason: 'empty' };
  if (id === undefined) {
    stopSpeaking();
    id = playbackId;
  }
  const audio = await speakFile(value, rate, voice, wait, id);
  if (id !== playbackId || audio) return { ok: true };
  return speakTts(value, lang, rate, wait);
}

/**
 * Speak `texts` one after another: each line waits for the previous audio to
 * end, plus a short `pause`. `optionsOf(text, index)` gives speak() options;
 * `isPlaying()` (read between lines) lets the caller cancel the chain.
 * Resolves true when the whole list played, false when it was cancelled.
 */
export async function speakAll(
  texts,
  { optionsOf, isPlaying = () => true, pause = LINE_PAUSE_MS } = {},
) {
  const list = Array.isArray(texts) ? texts : [];
  if (!isPlaying()) return false;
  if (!list.length) return true;
  stopSpeaking();
  const id = playbackId;
  const active = () => id === playbackId && isPlaying();
  for (let i = 0; i < list.length; i += 1) {
    if (!active()) return false;
    await runSpeak(list[i], optionsOf?.(list[i], i), true, id);
    if (!active()) return false;
    if (i < list.length - 1) await new Promise((resolve) => {
      const timer = setTimeout(done, pause);
      function done() {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      }
      waiters.add(done);
    });
  }
  return active();
}

/**
 * Drop the cached index and stop any playing file. For tests and for callers
 * that switch origin/base at runtime; not needed in normal use.
 */
export function resetAudioCache() {
  stopSpeaking();
  indexPromise = null;
  indexValue = null;
}

/** Normalise a BCP-47 tag for comparison: 'zh_CN' -> 'zh-cn'. */
function norm(tag) {
  return String(tag ?? '').toLowerCase().replace(/_/g, '-');
}

/**
 * Pick the best voice for `lang`: exact match, then same base language,
 * then nothing (browser default).
 */
function pickVoice(lang) {
  const voices = globalThis.speechSynthesis?.getVoices?.() ?? [];
  if (!voices.length) return null;
  const want = norm(lang);
  const base = want.split('-')[0];
  return (
    voices.find((v) => norm(v.lang) === want) ??
    voices.find((v) => norm(v.lang).startsWith(base)) ??
    null
  );
}
