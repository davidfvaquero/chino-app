/**
 * zip.js — minimal ZIP reader for Anki packages (.apkg / .colpkg).
 *
 * No dependencies: parsing happens here; decompression uses
 * `DecompressionStream('deflate-raw')` in the browser and `node:zlib` in Node.
 * Entries are read one at a time, so a big .colpkg is never copied whole into
 * memory when the caller passes a `Blob`/`File` (`File.slice` per entry).
 *
 * Errors are `ZipError` instances with a short machine code:
 *   'not-a-zip' | 'zip64' | 'too-large' | 'bad-entry' | 'inflate-unsupported' |
 *   'inflate-failed' | 'missing-entry'
 *
 * Exports:
 *   ZipError
 *   openZip(source, {maxBytes}) -> ZipArchive
 *   ZipArchive#names / #has(name) / #raw(name) / #read(name)
 *
 * `source` is a `Uint8Array`, a `Blob` or a `File`.
 */

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
/**
 * One limit for the whole package: the archive may be at most this big and its
 * entries may expand to at most this. Two different limits only let a file pass
 * the input check and fail the output one.
 */
export const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024 * 1024; // 512 MB
const DEFAULT_MAX_BYTES = DEFAULT_MAX_OUTPUT_BYTES;

export const isNode = () =>
  typeof process !== 'undefined' &&
  !!process.versions?.node &&
  typeof window === 'undefined' &&
  typeof document === 'undefined';

/** Small random-access cursor over a Uint8Array, Blob or File. */
class Source {
  constructor(input) {
    if (input instanceof Uint8Array) {
      this.bytes = input;
      this.size = input.byteLength;
    } else if (input && typeof input.slice === 'function' && typeof input.size === 'number') {
      this.blob = input;
      this.size = input.size;
    } else {
      throw new ZipError('not-a-zip', 'expected a Uint8Array, Blob or File');
    }
  }

  async slice(start, end = this.size) {
    const from = Math.max(0, Math.min(start, this.size));
    const to = Math.max(from, Math.min(end, this.size));
    if (this.bytes) return this.bytes.subarray(from, to);
    return new Uint8Array(await this.blob.slice(from, to).arrayBuffer());
  }
}

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

const utf8 = (bytes) => new TextDecoder('utf-8').decode(bytes);

async function inflateRaw(bytes) {
  if (isNode()) {
    try {
      const zlib = await import('node:zlib');
      return new Uint8Array(zlib.inflateRawSync(bytes));
    } catch (error) {
      throw new ZipError('inflate-failed', `deflate-raw failed: ${error.message}`);
    }
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new ZipError('inflate-unsupported', 'this browser cannot decompress deflated zip entries');
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new ZipError('inflate-failed', `deflate-raw failed: ${error.message}`);
  }
}

/** Find the End Of Central Directory record by scanning backwards. */
async function locateEocd(source) {
  if (source.size < EOCD_MIN) throw new ZipError('not-a-zip', 'file is smaller than a zip header');
  const window = Math.min(source.size, EOCD_MIN + MAX_COMMENT);
  const tail = await source.slice(source.size - window);
  for (let i = tail.length - EOCD_MIN; i >= 0; i -= 1) {
    if (u32(tail, i) !== SIG_EOCD) continue;
    const commentLength = u16(tail, i + 20);
    if (i + EOCD_MIN + commentLength !== tail.length) continue;
    return {
      entries: u16(tail, i + 10),
      cdSize: u32(tail, i + 12),
      cdOffset: u32(tail, i + 16),
    };
  }
  throw new ZipError('not-a-zip', 'no zip end-of-central-directory record found');
}

/** Parse the central directory into `{name, method, compressedSize, size, offset}`. */
async function readCentralDirectory(source, eocd) {
  if (eocd.cdSize === 0xffffffff || eocd.cdOffset === 0xffffffff) {
    throw new ZipError('zip64', 'zip64 archives are not supported');
  }
  if (eocd.cdOffset + eocd.cdSize > source.size) {
    throw new ZipError('not-a-zip', 'central directory points past the end of the file');
  }
  const cd = await source.slice(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
  const entries = [];
  let i = 0;
  for (let n = 0; n < eocd.entries; n += 1) {
    if (i + 46 > cd.length || u32(cd, i) !== SIG_CENTRAL) {
      throw new ZipError('not-a-zip', `corrupt central directory entry #${n}`);
    }
    const flags = u16(cd, i + 8);
    const method = u16(cd, i + 10);
    const compressedSize = u32(cd, i + 20);
    const size = u32(cd, i + 24);
    const nameLength = u16(cd, i + 28);
    const extraLength = u16(cd, i + 30);
    const commentLength = u16(cd, i + 32);
    const offset = u32(cd, i + 42);
    const nameBytes = cd.subarray(i + 46, i + 46 + nameLength);
    // Bit 11 marks UTF-8 names; Anki always writes UTF-8 either way.
    const name = utf8(nameBytes);
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new ZipError('zip64', 'zip64 entries are not supported');
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError('bad-entry', `unsupported compression method ${method} for "${name}"`);
    }
    entries.push({ name, method, compressedSize, size, offset, flags });
    i += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export class ZipArchive {
  constructor(source, entries, { maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = {}) {
    this.source = source;
    this.entries = entries.filter((entry) => !entry.name.endsWith('/'));
    this.byName = new Map(this.entries.map((entry) => [entry.name, entry]));
    this.maxOutputBytes = maxOutputBytes;
    this.readBytes = 0;
  }

  /** Refuses output over the budget before/after materialising it. */
  checkOutput(size, name) {
    const value = Number(size ?? 0);
    if (value > this.maxOutputBytes || this.readBytes + value > this.maxOutputBytes) {
      throw new ZipError('too-large', `"${name}" would expand past the ${this.maxOutputBytes}-byte limit`);
    }
  }

  get names() {
    return this.entries.map((entry) => entry.name);
  }

  /**
   * Starts a new read pass. The budget guards one pass (one import attempt),
   * not the lifetime of the archive: a retry that reads the same entries again
   * must not be refused for bytes the first attempt already counted.
   */
  resetBudget() {
    this.readBytes = 0;
  }

  has(name) {
    return this.byName.has(name);
  }

  entry(name) {
    return this.byName.get(name) ?? null;
  }

  /** Stored bytes of one entry, still compressed when the entry is deflated. */
  async raw(name) {
    const entry = this.byName.get(name);
    if (!entry) throw new ZipError('missing-entry', `"${name}" is not in the zip`);
    if (entry.offset + 30 > this.source.size) {
      throw new ZipError('not-a-zip', `entry "${name}" points past the end of the file`);
    }
    const header = await this.source.slice(entry.offset, entry.offset + 30);
    if (u32(header, 0) !== SIG_LOCAL) {
      throw new ZipError('bad-entry', `entry "${name}" has no local file header`);
    }
    const nameLength = u16(header, 26);
    const extraLength = u16(header, 28);
    const start = entry.offset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > this.source.size) {
      throw new ZipError('not-a-zip', `entry "${name}" is truncated`);
    }
    return this.source.slice(start, end);
  }

  /** Decompressed bytes of one entry (checked against the output budget). */
  async read(name) {
    const entry = this.byName.get(name);
    if (!entry) throw new ZipError('missing-entry', `"${name}" is not in the zip`);
    this.checkOutput(entry.size, name);
    const raw = await this.raw(name);
    const out = entry.method === 0 ? raw : await inflateRaw(raw);
    // The central directory can lie about the size: measure what came out.
    this.checkOutput(out.length, name);
    this.readBytes += out.length;
    return out;
  }
}

/**
 * Opens a zip archive. Rejects files over `maxBytes` (default 512 MB) and
 * archives whose entries declare more than `maxOutputBytes` decompressed
 * (default the same 512 MB) before reading anything else, so a wrong file
 * cannot exhaust memory by accident. `read()` keeps counting the real output;
 * `resetBudget()` starts a new pass (a retry of the same import).
 */
export async function openZip(input, { maxBytes = DEFAULT_MAX_BYTES, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = {}) {
  const source = new Source(input);
  if (source.size > maxBytes) {
    throw new ZipError('too-large', `archive is ${source.size} bytes (limit ${maxBytes})`);
  }
  const eocd = await locateEocd(source);
  const entries = (await readCentralDirectory(source, eocd)).filter((entry) => !entry.name.endsWith('/'));
  const declared = entries.reduce((sum, entry) => sum + Number(entry.size ?? 0), 0);
  if (declared > maxOutputBytes) {
    throw new ZipError('too-large', `archive expands to ${declared} bytes (limit ${maxOutputBytes})`);
  }
  return new ZipArchive(source, entries, { maxOutputBytes });
}
