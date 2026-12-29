# Audio — the app's own Mandarin voice

The app used to speak Chinese through the browser's `speechSynthesis`, so the
voice (and often the tone quality) changed on every phone. This folder documents
the fix: **the audio is pre-generated and shipped with the app**.

- Output: `public/audio/<sha1(text)[:16]>.mp3` + `public/audio/index.json`
- Generator: `scripts/build-audio-azure.py`
- Voice: **Azure AI Speech**, two neural voices, see [`CREDITS.md` §8](../CREDITS.md)
  for the terms. **Two** speakers, so a dialogue's two people sound different:
  `zh-CN-XiaoxiaoNeural` (speaker A, every word and sentence) and
  `zh-CN-YunyangNeural` (speaker B, stored under the index-key prefix `b:`).
- Speed: `<prosody rate='-5%'>`, a little slower than natural so it is easier to
  study from.

## What is shipped

| | |
| --- | --- |
| Unique texts | 1 921 (1 557 speaker A + 364 speaker B) |
| Audio files | 1 921 (one per text/voice) |
| Total size | **18.13 MB** (18 126 956 bytes) |
| `index.json` | 79 KB, 1 921 entries |
| Audio length | 2 094 s (34.9 min); mean 1.09 s, min 0.35 s, max 4.09 s |
| Format | MP3, mono, 64 kbps, 24 kHz, peak-normalised to −1 dBFS |
| Budget | < 30 MB — used ~60 % |

Coverage: every word of HSK 1–3 (`public/data/hsk/{1,2,3}.json`), the example
sentence of every lesson vocabulary entry (`public/data/lessons/{hsk1,hsk2,practical}/lesson-*.json`),
every word + phrase of the themes (`public/data/themes/theme-*.json`), every
line of every dialogue (`public/data/dialogues/dialogue-*.json`) and every line
of every reading (`public/data/readings/hsk{1,2,3}/reading-*.json`) — speaker A
under the first voice, speaker B under the `b:` variant.

MP3 rather than Ogg/Opus on purpose: it is the only low-bitrate voice codec that
plays everywhere, including iOS Safari. A one-second clip is ~8 KB, so a lesson
page costs a few tens of KB.

## `index.json` format

A **flat map from a key to a bare file name**:

```json
{"你好":"440ee0853ad1e99f.mp3","一":"d274eee8a175062a.mp3","b:你好！":"17ea5f507f1c9ab8.mp3"}
```

- The key is the string the app passes to `speak()` — the **exact text** with the
  same punctuation, no trimming by the consumer — for the **default voice**
  (`zh-CN-XiaoxiaoNeural`). A **non-default voice** is stored under a prefixed key:
  `<voice>:<text>`, where `<voice>` is the variant name (`b` today, speaker B's
  `zh-CN-YunyangNeural`). So the same line can ship two voices side by side
  (`你好` for A and `b:你好` for B) without either clobbering the other.
  Everything the app spoke before keeps its bare-text key, unchanged.
- The value is a **file name only**, relative to `index.json`'s own directory —
  there is no path and no leading slash, so the same file works at `/` and under
  a sub-path such as `/chino-app/`. Resolve it against the index URL, never
  against the origin:

```js
const indexUrl = new URL('audio/index.json', document.baseURI);
const index = await (await fetch(indexUrl)).json();
const key = voice && voice !== 'a' ? `${voice}:${text}` : text;  // 'a' = default
const file = index[key];                            // 'abc123.mp3' | undefined
if (file) audio.src = new URL(file, indexUrl).href; // -> .../audio/abc123.mp3
```

`src/audio.js` does exactly this: `speak(text, { voice })` resolves the key,
falling back to `speechSynthesis` when the text (or that voice) has no file. The
dialogues (`src/learn/dialogues.js`) and the readings' play buttons
(`src/screens/read.js`) pass `voice: 'b'` for a speaker-B line, so "play all"
alternates the two voices.

- A text that is **not** in the index has no file: the caller must fall back to
  `speechSynthesis` (see `src/audio.js`). The pipeline has no English voice, so
  the Latin part of a mixed string is not spoken — `wifi密码是什么？` is generated
  from `密码是什么？` while the index key stays the original string. A text whose
  Chinese is empty is left out of the index entirely, so the fallback path stays
  exercised.
- The file name is a hash of the text, so regenerating never changes names and
  the HTTP cache keeps working.

## Regenerating

Everything runs **outside the repo** except the MP3s, the index and the
`public/audio/.azure-done.json` marker: the key lives in
`/home/homelab/anki-privado/azure.env` (`AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`),
outside the repository, and is never printed, logged or committed. The script
reads it at run time and reports HTTP failures by status code only.

```sh
scripts/build-audio-azure.py --dry-run        # what is left + characters it costs
nice -n 19 scripts/build-audio-azure.py       # everything still missing
nice -n 19 scripts/build-audio-azure.py --limit 200   # …in batches
scripts/build-audio-azure.py --force --only 长,重     # redo a few texts
scripts/build-audio-azure.py --control-check  # check the hard-to-read words
```

The plan is the free **F0** tier: 500 000 characters/month and the whole app
costs **10 225** (2 %), so a full regeneration fits many times over. One request
every ~0.3 s; a batch of 200 takes ~2 min. See
[`AUDIO-AZURE.md`](AUDIO-AZURE.md) for the full report (numbers, SSML, the 60
control words and the two pronunciation fixes).

The script is **idempotent**: a text recorded in `.azure-done.json` whose file is
still on disk is skipped, and the index is rewritten from what is actually on
disk, so an interrupted run resumes exactly where it stopped. A file left over
from the old Kokoro pipeline does **not** count as done — that marker is the only
thing that says "this clip came from Azure".

Each clip goes through ffmpeg: silence trimmed at both ends (leaving ~80 ms and a
0.35 s floor), peak-normalised to −1 dBFS, encoded mono 24 kHz 64 kbps.

### The old pipeline (obsolete)

`scripts/build-audio.py` (Kokoro-82M v1.1-zh) is **obsolete**: it still works and
documents how the first audio was made, but none of its audio is shipped any
more. Do not run it — it would overwrite the Azure files under the same names.
Its helpers are still imported by the Azure script for the text collection and
the naming/index rules, so it stays in the tree.

## Quality check

```sh
scripts/build-audio-azure.py --control-check
```

It takes the 60 hard words of `scripts/audio-control.json` and measures each
shipped clip against two homophones (the expected reading and the rival one):
whichever correlates better is the reading the clip actually has. Real output:
53 words measured, **0 read the wrong way**; 种 and 差 had to be forced with
`<sub alias>` because Azure read them zhòng and chā.

Whole-set audit (every entry of the index):

- 1 921 files, all present, smallest 3.1 KB, no orphans on disk.
- Duration 0.35–4.09 s; nothing silent, nothing clipped hard (peak ≈ −1 dBFS in
  every file, real speech RMS).
- File names = `sha1(text)[:16].mp3` (and `sha1("b\x00text")` for speaker B), so
  they match the index exactly.

## Not used, on purpose

- **Piper** — the licence of the concrete Chinese voices is unclear.
- **The browser's `speechSynthesis`** — only as the fallback for text without a
  file; the whole point is not to depend on the phone's voice.
- The Azure key is not in the repo and the audio is generated once, at build
  time: the app itself makes no request to Azure.
