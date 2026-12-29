/**
 * protobuf.js — the little protobuf decoding the Anki package format needs.
 *
 * New .apkg/.colpkg files (collection.anki21b) carry two protobuf messages:
 *   meta  = PackageMetadata { uint32 version = 1 }
 *   media = MediaEntries { repeated MediaEntry entries = 1 }
 *           MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3;
 *                        uint32 legacy_zip_filename = 255 }
 * Only those fields are decoded; anything else is skipped by wire type, so an
 * unknown extra field cannot break the reader.
 *
 * Exports: readFields(bytes), decodeMeta(bytes), decodeMediaEntries(bytes)
 */
import { ZipError } from './zip.js';

export class PbError extends ZipError {
  constructor(message) {
    super('bad-protobuf', message);
    this.name = 'PbError';
  }
}

/** Iterate wire-format fields: `{field, wire, bytes?|int?}`. */
export function readFields(bytes) {
  const fields = [];
  let i = 0;
  const varint = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      if (i >= bytes.length) throw new PbError('truncated varint');
      const byte = bytes[i];
      i += 1;
      value |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value >>> 0;
      shift += 7;
      if (shift > 63) throw new PbError('varint too long');
    }
  };
  while (i < bytes.length) {
    const key = varint();
    const field = key >>> 3;
    const wire = key & 7;
    if (!field) throw new PbError('field number 0');
    if (wire === 0) fields.push({ field, wire, int: varint() });
    else if (wire === 1) {
      if (i + 8 > bytes.length) throw new PbError('truncated fixed64');
      fields.push({ field, wire, int: Number(new DataView(bytes.buffer, bytes.byteOffset + i, 8).getBigUint64(0)) });
      i += 8;
    } else if (wire === 2) {
      const length = varint();
      if (i + length > bytes.length) throw new PbError('truncated length-delimited field');
      fields.push({ field, wire, bytes: bytes.subarray(i, i + length) });
      i += length;
    } else if (wire === 5) {
      if (i + 4 > bytes.length) throw new PbError('truncated fixed32');
      fields.push({ field, wire, int: new DataView(bytes.buffer, bytes.byteOffset + i, 4).getUint32(0) });
      i += 4;
    } else {
      throw new PbError(`unsupported wire type ${wire}`);
    }
  }
  return fields;
}

const text = (bytes) => new TextDecoder('utf-8').decode(bytes);

/** PackageMetadata -> { version }. 3 = latest (zstd + protobuf media list). */
export function decodeMeta(bytes) {
  const meta = { version: 0 };
  for (const item of readFields(bytes)) {
    if (item.field === 1 && item.wire === 0) meta.version = item.int;
  }
  return meta;
}

/** MediaEntries -> [{ name, size, sha1, legacyIndex }]. */
export function decodeMediaEntries(bytes) {
  const entries = [];
  for (const item of readFields(bytes)) {
    if (item.field !== 1 || item.wire !== 2) continue;
    const entry = { name: '', size: 0, sha1: null, legacyIndex: null };
    for (const field of readFields(item.bytes)) {
      if (field.field === 1 && field.wire === 2) entry.name = text(field.bytes);
      else if (field.field === 2 && field.wire === 0) entry.size = field.int;
      else if (field.field === 3 && field.wire === 2) entry.sha1 = field.bytes;
      else if (field.field === 255 && field.wire === 0) entry.legacyIndex = field.int;
    }
    if (entry.name) entries.push(entry);
  }
  return entries;
}
