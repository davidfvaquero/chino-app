# Anki packages — how the reader works

`src/anki/` reads Anki's own `.apkg` / `.colpkg` files in the browser and in Node.
It is pure logic (no DOM, no app storage) and it never sends a file anywhere.

> **Privacy:** a real deck is David's. Deck content (notes, sentences, audio,
> images, deck names) is never committed, never uploaded and never printed by the
> tests. The tests build **synthetic** packages at run time
> (`tests/anki-package.test.mjs`); nothing is read from disk.
>
> **What leaves the device with an account:** the whole stored `srs` value of
> every review card — that is the text (hanzi, pinyin, meanings, example, and the
> two already-rendered card sides) plus its schedule (interval, ease, reps,
> lapses, dates) — is pushed to `sync_blobs`. Media blobs are not part of `srs`:
> they stay in this device's IndexedDB. Guest mode (no account) never calls
> `fetch`, so nothing is sent.

## Files

| File | Responsibility |
| --- | --- |
| `src/anki/zip.js` | Minimal ZIP reader: central directory, stored + deflate entries, `Blob`/`File` slicing, size limit. |
| `src/anki/protobuf.js` | The two protobuf messages of the new format: `meta` (version) and `media` (name/size/sha1). |
| `src/anki/html.js` | `stripAnki(html)` / `decodeEntities(text)`: field text plus `[sound:]` and `<img src>` lists. |
| `src/anki/sqlite.js` | Lazily loads the vendored sql.js (WebAssembly) and fzstd; Node uses `require`, the browser injects one same-origin script. |
| `src/anki/package.js` | `readAnkiPackage(input)` + `sm2FromCard(card, {crt})`. Entry point. |
| `public/vendor/` | sql.js 1.17.0 (`sql-wasm.js`, `sql-wasm.cjs`, `sql-wasm.wasm`) and fzstd 0.1.1 (`fzstd.mjs`), with their MIT licences (see `CREDITS.md` §7b). |

Nothing is precached by the service worker: the engine loads only when a screen
opens an import. The CSP added `'wasm-unsafe-eval'` to `script-src` (needed to
compile the same-origin WebAssembly); no CDN or remote origin was added.

## Package versions

An `.apkg` / `.colpkg` is a zip. Anki has written three shapes:

| Zip entries | Version | DB | Media list |
| --- | --- | --- | --- |
| `collection.anki2`, `media` | legacy 1 | plain SQLite (schema 11) | JSON `{"0":"name.mp3",...}` |
| `collection.anki21`, `media` | legacy 2 | plain SQLite (schema 11) | JSON map |
| `meta`, `collection.anki21b`, `media` | latest (3) | zstd-compressed SQLite (schema 18) | zstd protobuf `MediaEntries` |

Detection, in order:

1. If `meta` exists, decode `PackageMetadata.version` (plain protobuf, not
   compressed): 3 → latest, 2 → legacy 2, 1 → legacy 1, anything else → error
   `unsupported-version`.
2. Without `meta`, the newest collection entry wins:
   `collection.anki21b` > `collection.anki21` > `collection.anki2`.
3. New packages also carry a dummy `collection.anki2` (~50 KB) telling old Anki
   to update. Because anki21b wins, that file is never opened.

Media files are always stored inside the zip under their **index**
(`"0"`, `"1"`, …). In latest packages the file bytes themselves are also
zstd-compressed.

## Result shape

```js
const result = await readAnkiPackage(file, { maxBytes, mediaBytes });
if (!result.ok) return result.error;      // { code, message }
```

- `decks`: `[{ id, name, path, parent }]` — `name` keeps `::` (`Parent::Child`),
  `path` splits it and `parent` is the full parent name or `null`.
- `models`: `[{ id, name, kind: 'normal'|'cloze', fields: [{name, ord}],
  templates: [{name, ord, qfmt, afmt}], css, tags }]`.
  Schema 18 reads `notetypes` + `fields` + `templates`; schema 11 parses the
  `col.models` JSON. Both become the same shape.
- `notes`: `[{ id, guid, mid, mod, tags, fields }]` — `fields` split on `0x1f`.
- `cards`: `[{ id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses,
  left, odue, data }]` — raw Anki columns.
- `revlog`: `[{ id, cid, ease, ivl, lastIvl, factor, time, type }]`.
- `crt`, `crtMs`, `conf`: collection creation (seconds / ms) and preferences
  (`perDay`, scheduler version…).
- `media`: `{ [originalName]: { entry, size, mime, compressed, sha1 } }` and
  `readMedia(name)` → bytes (lazy; `mediaBytes: true` also fills `.bytes`).
  MIME comes from the extension (mp3, ogg, wav, m4a, jpg, png, gif, webp, svg…).

## Scheduling → `src/srs.js`

`sm2FromCard(card, { crt })` translates one Anki card; it does not touch the app
deck. Anki stores `due` in two different units:

- **review** (`type: 2`): `due` is a **day number since `col.crt`** →
  `dueMs = (crt + due * 86400) * 1000`; `interval = ivl` (days),
  `ease = max(1.3, factor / 1000)`.
- **learning** (`type: 1` / `3`): `due` is a Unix timestamp in seconds →
  `dueMs = due * 1000`, `learning: true`, `interval = ivl / 1440` (minutes).
- **new** (`type: 0`): `learning: true`, `due: null` — the importer decides when
  a new card enters, so the daily new-card cap still applies.
- **suspended / buried** (`queue` -1, -2, -3): imported with
  `suspended: true`, so the review queue can skip them.
- **FSRS**: if `cards.data` carries `s`/`d` (stability/difficulty), they are
  returned as `fsrs: {s, d}`. SM-2 keeps using `ivl` and `due`; nothing else
  changes.
- `odue` (overdue, from a filtered deck) wins over `due` when non-zero.

History: `revlog` rows are keyed by their own `id`, so re-importing the same
package cannot duplicate a review event.

## Field text

`stripAnki('<b>你好</b><br>[sound:a.mp3]<img src="b.png">')` →
`{ text: '你好', sounds: ['a.mp3'], images: ['b.png'] }`.

Bold/italic text stays as plain text, `<br>` and block tags become spaces,
named and numeric entities are decoded, `{{c1::…}}` cloze markers stay visible
for the importer to interpret.

## Errors

`readAnkiPackage` never throws on bad input; it returns
`{ ok: false, error: { code, message } }` with one of:
`not-a-zip`, `zip64`, `too-large`, `bad-entry`, `bad-protobuf`,
`inflate-failed`, `inflate-unsupported`, `unsupported-version`,
`no-collection`, `empty-db`, `sqlite-failed`, `zstd-failed`.

## Limits and checks

- One limit for the whole package: **512 MB**. `maxBytes` (the file itself) and
  `maxOutputBytes` (what its entries may expand to) default to the same value,
  so a package cannot pass the input check and then fail the output one.
  `maxBytes` is checked before reading anything.
- The decompressed-byte budget guards **one import attempt**: a retry with the
  same preview calls `result.resetBudget()` and starts counting from zero.
- ZIP64 is not supported (Anki packages are far below 4 GB); it fails cleanly.
- 5.000 notes read in **< 3 s** in Node (`tests/anki-package.test.mjs`), and the
  entries are read one at a time so a `File` is never copied whole into memory.
- An import reads and stores media **one file at a time** (only the file being
  written is in memory); the files already stored are put back if the import is
  cancelled or fails.
