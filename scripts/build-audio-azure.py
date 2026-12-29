#!/usr/bin/env python3
"""Regenerate the app's Mandarin audio with Azure AI Speech (stdlib only).

Replaces the Kokoro pipeline (`scripts/build-audio.py`, kept for reference and
now marked obsolete) with two Azure neural voices:

  a  zh-CN-XiaoxiaoNeural   speaker A, every word, phrase and sentence
  b  zh-CN-YunyangNeural    speaker B of dialogues and readings (`b:` keys)

Same file names (`sha1(text)[:16].mp3`, and `sha1("b\\x00" + text)` for speaker
B) and the same `public/audio/index.json` map, so the app does not change: the
text collection, the key scheme and the index builder are imported from
`scripts/build-audio.py` instead of being re-implemented.

Credentials are read at run time from an env file **outside the repo**
(default `/home/homelab/anki-privado/azure.env`, `AZURE_SPEECH_KEY` and
`AZURE_SPEECH_REGION`). The key is never printed, logged, stored or committed,
and HTTP errors are reported by status code only (headers are never echoed).

Each clip: SSML with `<prosody rate='-5%'>`, then ffmpeg trims the silence at
both ends (leaving ~80 ms), pads 80 ms of tail, peak-normalises to -1 dBFS and
encodes mono 24 kHz 64 kbps MP3.

Resumable: `public/audio/.azure-done.json` records the files already produced
by Azure (file name -> characters sent), so an interrupted run continues where
it stopped and never mistakes an old Kokoro file for a new one. `--limit N`
generates in batches, `--dry-run` lists what is left, `--force` redoes files
(after a pronunciation fix), `--control-check` measures the shipped clips of
`scripts/audio-control.json` against a homophone reference.

Usage:
    scripts/build-audio-azure.py --dry-run
    nice -n 19 scripts/build-audio-azure.py --limit 200
    scripts/build-audio-azure.py --control-check
    scripts/build-audio-azure.py --force --only 长,重,还
"""
from __future__ import annotations

import argparse
import array
import importlib.util
import json
import math
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from xml.sax.saxutils import escape

sys.dont_write_bytecode = True  # no scripts/__pycache__ from importing build-audio.py

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "public" / "audio"
INDEX_PATH = OUT_DIR / "index.json"
DONE_PATH = OUT_DIR / ".azure-done.json"
CONTROL_PATH = ROOT / "scripts" / "audio-control.json"
DEFAULT_ENV = Path("/home/homelab/anki-privado/azure.env")

FFMPEG = Path("/home/homelab/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffmpeg")
FFPROBE = FFMPEG.with_name("ffprobe")

VOICES = {"a": "zh-CN-XiaoxiaoNeural", "b": "zh-CN-YunyangNeural"}
OUTPUT_FORMAT = "audio-24khz-96kbitrate-mono-mp3"
RATE = "-5%"
SAMPLE_RATE = 24000
BITRATE = "64k"
MIN_BYTES = 2000
PAUSE = 0.3            # seconds between requests
MAX_ATTEMPTS = 5
# Trim the silence at both ends only (a long sentence keeps its inner pauses):
# reverse, trim, reverse again. Then leave 80 ms of tail.
TRIM = (
    "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-45dB,"
    "areverse,"
    "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-45dB,"
    "areverse,"
    "apad=pad_dur=0.08,"
    # A single syllable can trim down to ~0.25 s; keep every clip above 0.35 s.
    "apad=whole_dur=0.35"
)


def legacy():
    """The Kokoro script, for the text collection and the naming/index rules."""
    spec = importlib.util.spec_from_file_location("chino_build_audio", ROOT / "scripts" / "build-audio.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def read_env(path: Path) -> tuple[str, str]:
    """(key, region) from the env file. Never prints or returns the key onward."""
    if not path.exists():
        sys.exit(
            f"Falta {path} con AZURE_SPEECH_KEY y AZURE_SPEECH_REGION. "
            "No puedo generar audio sin credenciales."
        )
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, _, value = line.partition("=")
        values[name.strip()] = value.strip().strip('"').strip("'")
    key = values.get("AZURE_SPEECH_KEY", "")
    region = values.get("AZURE_SPEECH_REGION", "northeurope") or "northeurope"
    if not key:
        sys.exit(f"{path} no tiene AZURE_SPEECH_KEY.")
    return key, region


def endpoint(region: str) -> str:
    return f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1"


def ssml(text: str, voice: str, control: dict) -> str:
    """SSML for `text`. A control entry with "say" forces the reading with a
    `<sub alias>` homophone (Azure rejects `alphabet='sapi'` for zh-CN)."""
    spoken = escape(legacy().spoken(text))
    say = control.get("say")
    if say:
        spoken = f"<sub alias={quote_attr(say)}>{spoken}</sub>"
    return (
        "<speak version='1.0' xml:lang='zh-CN'>"
        f"<voice name='{voice}'><prosody rate='{RATE}'>{spoken}</prosody></voice>"
        "</speak>"
    )


def quote_attr(value: str) -> str:
    return "'" + escape(value, {'"': "&quot;", "'": "&apos;"}) + "'"


def synth(body: str, key: str, url: str, attempts: int = MAX_ATTEMPTS) -> bytes:
    """POST the SSML and return the MP3 bytes. Retries 429/5xx with backoff."""
    delay = 2.0
    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(url, data=body.encode("utf-8"), method="POST")
        req.add_header("Ocp-Apim-Subscription-Key", key)
        req.add_header("Content-Type", "application/ssml+xml")
        req.add_header("X-Microsoft-OutputFormat", OUTPUT_FORMAT)
        req.add_header("User-Agent", "chino-app-audio/1.0")
        try:
            with urllib.request.urlopen(req, timeout=90) as response:
                data = response.read()
            if len(data) < MIN_BYTES:
                raise RuntimeError(f"respuesta de {len(data)} bytes")
            return data
        except urllib.error.HTTPError as exc:
            # Status code only: the response body and the headers are never echoed.
            if exc.code == 429 or 500 <= exc.code < 600:
                if attempt == attempts:
                    sys.exit(f"Azure {exc.code} tras {attempts} intentos; paro.")
                wait = delay
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                if retry_after and retry_after.strip().isdigit():
                    wait = max(wait, float(retry_after.strip()))
                print(f"  Azure {exc.code}; reintento en {wait:.0f}s", flush=True)
                time.sleep(wait)
                delay = min(delay * 2, 60.0)
                continue
            sys.exit(f"Azure HTTP {exc.code}. Revisa la clave, la region y la cuota (no muestro la respuesta).")
        except (urllib.error.URLError, TimeoutError, RuntimeError) as exc:
            if attempt == attempts:
                sys.exit(f"Fallo de red tras {attempts} intentos: {type(exc).__name__}")
            print(f"  {type(exc).__name__}; reintento en {delay:.0f}s", flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 60.0)
    raise AssertionError("unreachable")


def peak_db(raw: Path) -> float | None:
    """Peak level of the trimmed signal, in dBFS (None when it is silent)."""
    result = subprocess.run(
        [str(FFMPEG), "-hide_banner", "-nostats", "-i", str(raw), "-af", f"{TRIM},volumedetect", "-f", "null", "-"],
        capture_output=True, text=True,
    )
    for line in result.stderr.splitlines():
        if "max_volume:" in line:
            value = line.split("max_volume:")[1].strip().split()[0]
            return None if value.startswith("-inf") else float(value)
    return None


def postprocess(mp3: bytes, target: Path, tmp: Path) -> None:
    """Trim, normalise to -1 dBFS and encode mono 24 kHz 64 kbps MP3."""
    raw = tmp / "azure.mp3"
    raw.write_bytes(mp3)
    peak = peak_db(raw)
    if peak is None:
        raise RuntimeError("el clip es silencio")
    gain = max(-20.0, min(20.0, -1.0 - peak))
    result = subprocess.run(
        [str(FFMPEG), "-hide_banner", "-loglevel", "error", "-y", "-i", str(raw),
         "-af", f"{TRIM},volume={gain:.2f}dB",
         "-ac", "1", "-ar", str(SAMPLE_RATE), "-b:a", BITRATE, "-c:a", "libmp3lame",
         "-map_metadata", "-1", str(target)],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg: {result.stderr.strip()[:200]}")


def duration(path: Path) -> float:
    result = subprocess.run(
        [str(FFPROBE), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    try:
        return float(result.stdout.strip())
    except ValueError:
        return 0.0


def pcm(path: Path) -> list[float]:
    """16 kHz mono PCM of `path`, trimmed to the speech."""
    raw = subprocess.run(
        [str(FFMPEG), "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        capture_output=True,
    ).stdout
    samples = array.array("h")
    samples.frombytes(raw)
    values = [s / 32768.0 for s in samples]
    start, end = 0, len(values)
    while start < end and abs(values[start]) < 0.01:
        start += 1
    while end > start and abs(values[end - 1]) < 0.01:
        end -= 1
    return values[start:end]


def similarity(a: list[float], b: list[float], max_lag: int = 800) -> float:
    """Best normalised cross-correlation over a small lag window.

    Same syllable, same voice -> ~1.0; a different reading -> ~0.2.
    """
    best = -1.0
    for lag in range(-max_lag, max_lag + 1, 8):
        x, y = (a, b[lag:]) if lag >= 0 else (a[-lag:], b)
        n = min(len(x), len(y))
        if n < 400:
            continue
        x, y = x[:n], y[:n]
        mx = sum(x) / n
        my = sum(y) / n
        sxy = sum((x[i] - mx) * (y[i] - my) for i in range(n))
        sxx = sum((v - mx) ** 2 for v in x)
        syy = sum((v - my) ** 2 for v in y)
        if sxx <= 0 or syy <= 0:
            continue
        best = max(best, sxy / math.sqrt(sxx * syy))
    return best


def load_done() -> dict[str, int]:
    if not DONE_PATH.exists():
        return {}
    try:
        data = json.loads(DONE_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return {k: int(v) for k, v in data.items() if isinstance(v, int)}


def save_done(done: dict[str, int]) -> None:
    tmp = DONE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(done, ensure_ascii=False, indent=0, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(tmp, DONE_PATH)


def rebuild_index(mod) -> dict[str, str]:
    index = mod.build_index()
    INDEX_PATH.write_text(
        json.dumps(index, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    return index


def control_check(mod, key: str, url: str) -> int:
    """Measure each control word against both candidate readings.

    A word the app ships is measured on the real file in `public/audio`; a word
    that is not in the index (the app never says it on its own) is synthesised
    on the fly, so the list still tells us how Azure reads it. The intended
    reading (`ref`) and the rival one (`other`) are synthesised as homophones:
    whichever correlates better is the reading the shipped clip actually has.
    """
    control = json.loads(CONTROL_PATH.read_text(encoding="utf-8"))["words"]
    index = json.loads(INDEX_PATH.read_text(encoding="utf-8"))
    bad = measured = 0
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for word, entry in control.items():
            ref = entry.get("ref")
            if not ref:
                print(f"{word:<6} {entry['pinyin']:<26} sin referencia automatica")
                continue
            name = index.get(word)
            if name:
                source = OUT_DIR / name
            else:
                source = tmp / "word.mp3"
                source.write_bytes(synth(ssml(word, VOICES["a"], entry), key, url))
                time.sleep(PAUSE)
            samples = pcm(source)
            scores = {}
            for field in ("ref", "other"):
                candidate = entry.get(field)
                if not candidate:
                    continue
                ref_path = tmp / f"{field}.mp3"
                ref_path.write_bytes(synth(ssml(candidate, VOICES["a"], {}), key, url))
                scores[field] = similarity(samples, pcm(ref_path))
                time.sleep(PAUSE)
            measured += 1
            want = scores.get("ref", -1.0)
            rival = scores.get("other")
            if rival is None:
                verdict = "ok" if want >= 0.9 else "DUDA"
            elif want >= rival:
                verdict = "ok" if want - rival >= 0.15 or want >= 0.9 else "DUDA"
            else:
                verdict = "MAL"
            bad += 1 if verdict == "MAL" else 0
            detail = " ".join(f"{k}={v:+.2f}" for k, v in scores.items())
            where = "index" if name else "suelta"
            print(f"{word:<6} {entry['pinyin']:<26} {detail:<22} {verdict:<5} ({where})")
    print(f"\n{len(control)} palabras de control, {measured} medidas, {bad} leidas al reves")
    return 1 if bad else 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Regenerate the app's Mandarin audio with Azure AI Speech.")
    ap.add_argument("--limit", type=int, default=0, help="stop after N new files (batching)")
    ap.add_argument("--dry-run", action="store_true", help="list what would be generated")
    ap.add_argument("--force", action="store_true", help="redo files already generated by Azure")
    ap.add_argument("--only", default="", help="comma-separated texts to (re)generate")
    ap.add_argument("--voice", default="", help="only this voice variant (a, b)")
    ap.add_argument("--env", default=str(DEFAULT_ENV), help="env file with AZURE_SPEECH_KEY")
    ap.add_argument("--control-check", action="store_true", help="check the control words against their homophones")
    args = ap.parse_args()

    mod = legacy()
    control_all = json.loads(CONTROL_PATH.read_text(encoding="utf-8"))["words"] if CONTROL_PATH.exists() else {}
    control = {k: v for k, v in control_all.items() if v.get("say")}

    if args.control_check:
        key, region = read_env(Path(args.env))
        return control_check(mod, key, endpoint(region))

    voices = [args.voice] if args.voice else list(VOICES)
    only = {t.strip() for t in args.only.split(",") if t.strip()}
    done = load_done()
    todo: list[tuple[str, str, Path]] = []
    total = 0
    for voice in voices:
        texts = mod.voice_texts(voice)
        total += len(texts)
        for text in sorted(texts):
            name = mod.file_name(text, voice)
            target = OUT_DIR / name
            if only and text not in only:
                continue
            if not args.force and name in done and target.exists() and target.stat().st_size >= MIN_BYTES:
                continue
            todo.append((text, voice, target))

    print(f"{total} textos en total, {len(done)} ya hechos con Azure, {len(todo)} pendientes")
    if args.dry_run:
        chars = 0
        for text, voice, target in todo:
            chars += len(mod.spoken(text))
            print(f"{voice}  {mod.index_key(text, voice)}\t{target.name}")
        print(f"{len(todo)} ficheros, ~{chars} caracteres ({chars / 500000 * 100:.1f} % de la cuota F0)")
        return 0

    if not todo:
        rebuild_index(mod)
        print("nada que hacer")
        return 0

    key, region = read_env(Path(args.env))
    url = endpoint(region)
    if args.limit:
        todo = todo[: args.limit]

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    started = time.time()
    chars_used = 0
    made = 0
    failed: list[str] = []
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        for text, voice, target in todo:
            body = ssml(text, VOICES[voice], control.get(text, {}))
            chars = len(mod.spoken(text))
            try:
                postprocess(synth(body, key, url), target, tmp)
            except RuntimeError as exc:
                failed.append(f"{mod.index_key(text, voice)}: {exc}")
                print(f"  FALLO {text!r} ({voice}): {exc}", flush=True)
                continue
            chars_used += chars
            made += 1
            done[target.name] = chars
            save_done(done)
            if made % 20 == 0 or made == len(todo):
                elapsed = time.time() - started
                print(f"  {made}/{len(todo)}  {elapsed:.0f}s  {chars_used} caracteres  {text}", flush=True)
            time.sleep(PAUSE)

    index = rebuild_index(mod)
    sizes = [p.stat().st_size for p in OUT_DIR.glob("*.mp3")]
    print(
        f"hecho: {made} nuevos, {len(failed)} fallos, {len(index)} entradas en el index, "
        f"{sum(sizes) / 1e6:.2f} MB, {chars_used} caracteres de cuota, {time.time() - started:.0f}s"
    )
    if failed:
        print("fallos:\n  " + "\n  ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
