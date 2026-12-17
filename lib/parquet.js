'use strict';
/**
 * Dependency-free Apache Parquet reader.
 *  - Footer / FileMetaData via a Thrift compact-protocol decoder
 *  - Schema, logical/converted types, row groups, column chunks, statistics, key-value metadata
 *  - Data preview for flat columns: PLAIN, PLAIN_DICTIONARY, RLE_DICTIONARY, RLE (booleans)
 *    data pages v1 + v2, codecs UNCOMPRESSED, SNAPPY, GZIP, BROTLI, LZ4_RAW, ZSTD (if the runtime supports it)
 * Reads only the byte ranges it needs, so multi-GB files are fine.
 */
const fs = require('fs');
const zlib = require('zlib');

const TYPES = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY'];
const REPETITION = ['REQUIRED', 'OPTIONAL', 'REPEATED'];
const CONVERTED = ['UTF8', 'MAP', 'MAP_KEY_VALUE', 'LIST', 'ENUM', 'DECIMAL', 'DATE', 'TIME_MILLIS', 'TIME_MICROS', 'TIMESTAMP_MILLIS', 'TIMESTAMP_MICROS',
  'UINT_8', 'UINT_16', 'UINT_32', 'UINT_64', 'INT_8', 'INT_16', 'INT_32', 'INT_64', 'JSON', 'BSON', 'INTERVAL'];
const CODECS = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'LZO', 'BROTLI', 'LZ4', 'ZSTD', 'LZ4_RAW'];
const ENCODINGS = { 0: 'PLAIN', 2: 'PLAIN_DICTIONARY', 3: 'RLE', 4: 'BIT_PACKED', 5: 'DELTA_BINARY_PACKED', 6: 'DELTA_LENGTH_BYTE_ARRAY', 7: 'DELTA_BYTE_ARRAY', 8: 'RLE_DICTIONARY', 9: 'BYTE_STREAM_SPLIT' };

// ------------------------------------------------------------------ Thrift compact protocol
class ThriftReader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  byte() { return this.buf[this.pos++]; }
  varint() {
    let result = 0; let shift = 0; let b;
    do { b = this.buf[this.pos++]; result += (b & 0x7f) * Math.pow(2, shift); shift += 7; } while (b & 0x80);
    return result;
  }
  varintBig() {
    let result = 0n; let shift = 0n; let b;
    do { b = this.buf[this.pos++]; result |= BigInt(b & 0x7f) << shift; shift += 7n; } while (b & 0x80);
    return result;
  }
  zigzag() { const n = this.varint(); return n % 2 === 0 ? n / 2 : -(n + 1) / 2; }
  zigzag64() {
    const n = this.varintBig(); const v = (n >> 1n) ^ -(n & 1n);
    return (v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER)) ? Number(v) : v;
  }
  binary() { const len = this.varint(); const b = this.buf.subarray(this.pos, this.pos + len); this.pos += len; return b; }
  value(type) {
    switch (type) {
      case 1: return true; case 2: return false;
      case 3: { const b = this.byte(); return b > 127 ? b - 256 : b; }
      case 4: case 5: return this.zigzag();
      case 6: return this.zigzag64();
      case 7: { const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v; }
      case 8: return this.binary();
      case 9: case 10: return this.list();
      case 11: return this.map();
      case 12: return this.struct();
      default: throw new Error('Unknown thrift type ' + type);
    }
  }
  list() {
    const h = this.byte(); let size = h >> 4; const et = h & 0x0f;
    if (size === 15) size = this.varint();
    const out = new Array(size);
    for (let i = 0; i < size; i++) out[i] = (et === 1 || et === 2) ? this.byte() === 1 : this.value(et);
    return out;
  }
  map() {
    const size = this.varint(); const out = new Map();
    if (!size) return out;
    const kv = this.byte(); const kt = kv >> 4; const vt = kv & 0x0f;
    for (let i = 0; i < size; i++) out.set(this.value(kt), this.value(vt));
    return out;
  }
  struct() {
    const out = {}; let last = 0;
    for (;;) {
      const h = this.byte();
      if (h === 0) break;
      const t = h & 0x0f; const d = h >> 4;
      const id = d ? last + d : this.zigzag();
      last = id;
      out[id] = this.value(t);
    }
    return out;
  }
}

const str = (b) => (b ? Buffer.from(b).toString('utf8') : undefined);
const num = (v) => (typeof v === 'bigint' ? Number(v) : v);

function mapSchemaElement(s) {
  const lt = s[10];
  let logical = null;
  if (lt) {
    const k = Object.keys(lt)[0];
    const names = { 1: 'STRING', 2: 'MAP', 3: 'LIST', 4: 'ENUM', 5: 'DECIMAL', 6: 'DATE', 7: 'TIME', 8: 'TIMESTAMP', 10: 'INTEGER', 11: 'UNKNOWN', 12: 'JSON', 13: 'BSON', 14: 'UUID', 15: 'FLOAT16' };
    logical = { type: names[k] || 'UNKNOWN' };
    const v = lt[k];
    if (logical.type === 'DECIMAL') { logical.scale = v[1]; logical.precision = v[2]; }
    if (logical.type === 'TIMESTAMP' || logical.type === 'TIME') { logical.utc = v[1]; const u = v[2] || {}; logical.unit = u[1] ? 'MILLIS' : u[2] ? 'MICROS' : u[3] ? 'NANOS' : 'MILLIS'; }
    if (logical.type === 'INTEGER') { logical.bitWidth = v[1]; logical.signed = v[2]; }
  }
  return {
    type: s[1] !== undefined ? TYPES[s[1]] : null, typeLength: s[2], repetition: s[3] !== undefined ? REPETITION[s[3]] : null,
    name: str(s[4]), numChildren: s[5] || 0, converted: s[6] !== undefined ? CONVERTED[s[6]] : null, scale: s[7], precision: s[8], fieldId: s[9], logical
  };
}

function mapStats(st) {
  if (!st) return null;
  return { max: st[5] || st[1] || null, min: st[6] || st[2] || null, nullCount: st[3] !== undefined ? num(st[3]) : null, distinctCount: st[4] !== undefined ? num(st[4]) : null };
}

function mapColumnMeta(m) {
  return {
    type: TYPES[m[1]], encodings: (m[2] || []).map((e) => ENCODINGS[e] || String(e)), path: (m[3] || []).map(str), codec: CODECS[m[4]] || String(m[4]),
    numValues: num(m[5]), uncompressed: num(m[6]), compressed: num(m[7]), dataPageOffset: num(m[9]), indexPageOffset: m[10] !== undefined ? num(m[10]) : null,
    dictionaryPageOffset: m[11] !== undefined ? num(m[11]) : null, statistics: mapStats(m[12])
  };
}

/** Build a tree from the flattened schema list and annotate leaf columns with definition/repetition levels. */
function buildSchema(elements) {
  let i = 0;
  const leaves = [];
  function walk(path, maxDef, maxRep) {
    const el = elements[i++];
    const node = { ...el, children: [] };
    const def = maxDef + (el.repetition === 'OPTIONAL' || el.repetition === 'REPEATED' ? 1 : 0);
    const rep = maxRep + (el.repetition === 'REPEATED' ? 1 : 0);
    const p = path.concat(el.name);
    for (let c = 0; c < el.numChildren; c++) node.children.push(walk(p, def, rep));
    if (!el.numChildren) { node.path = p; node.maxDef = def; node.maxRep = rep; node.flat = p.length === 1 && rep === 0; leaves.push(node); }
    return node;
  }
  const root = elements[i++];
  const rootNode = { ...root, children: [] };
  while (i < elements.length) rootNode.children.push(walk([], 0, 0));
  return { root: rootNode, leaves };
}

function readFooter(fd, size) {
  if (size < 12) throw new Error('File too small to be Parquet');
  const tail = Buffer.alloc(8); fs.readSync(fd, tail, 0, 8, size - 8);
  if (tail.toString('ascii', 4, 8) !== 'PAR1') {
    if (tail.toString('ascii', 4, 8) === 'PARE') throw new Error('Encrypted Parquet files are not supported');
    throw new Error('Not a Parquet file (missing PAR1 magic)');
  }
  const len = tail.readUInt32LE(0);
  const meta = Buffer.alloc(len); fs.readSync(fd, meta, 0, len, size - 8 - len);
  const fm = new ThriftReader(meta).struct();
  const elements = (fm[2] || []).map(mapSchemaElement);
  const schema = buildSchema(elements);
  const rowGroups = (fm[4] || []).map((rg, idx) => ({
    index: idx, numRows: num(rg[3]), totalByteSize: num(rg[2]), totalCompressedSize: rg[6] !== undefined ? num(rg[6]) : null,
    columns: (rg[1] || []).map((cc) => ({ filePath: str(cc[1]), fileOffset: num(cc[2]), meta: mapColumnMeta(cc[3] || {}) }))
  }));
  const kv = (fm[5] || []).map((k) => ({ key: str(k[1]), value: str(k[2]) }));
  return { version: fm[1], numRows: num(fm[3]), createdBy: str(fm[6]), schema, rowGroups, keyValue: kv, footerLength: len };
}

// ------------------------------------------------------------------ decompression
function snappyDecompress(src) {
  let pos = 0; let len = 0; let shift = 0; let b;
  do { b = src[pos++]; len |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
  const out = Buffer.allocUnsafe(len); let op = 0;
  while (pos < src.length) {
    const tag = src[pos++]; const t = tag & 3;
    if (t === 0) {
      let l = tag >> 2;
      if (l >= 60) { const nb = l - 59; l = 0; for (let i = 0; i < nb; i++) l |= src[pos++] << (8 * i); }
      l += 1;
      src.copy(out, op, pos, pos + l); pos += l; op += l;
    } else {
      let l; let off;
      if (t === 1) { l = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[pos++]; }
      else if (t === 2) { l = (tag >> 2) + 1; off = src[pos] | (src[pos + 1] << 8); pos += 2; }
      else { l = (tag >> 2) + 1; off = src.readUInt32LE(pos); pos += 4; }
      if (off === 0 || off > op) throw new Error('Corrupt snappy data');
      for (let i = 0; i < l; i++) { out[op] = out[op - off]; op++; }
    }
  }
  return out;
}

function lz4RawDecompress(src, outLen) {
  const out = Buffer.allocUnsafe(outLen); let ip = 0; let op = 0;
  while (ip < src.length) {
    const token = src[ip++];
    let lit = token >> 4;
    if (lit === 15) { let b; do { b = src[ip++]; lit += b; } while (b === 255); }
    src.copy(out, op, ip, ip + lit); ip += lit; op += lit;
    if (ip >= src.length) break;
    const off = src[ip] | (src[ip + 1] << 8); ip += 2;
    let ml = (token & 15);
    if (ml === 15) { let b; do { b = src[ip++]; ml += b; } while (b === 255); }
    ml += 4;
    for (let i = 0; i < ml; i++) { out[op] = out[op - off]; op++; }
  }
  return out.subarray(0, op);
}

function decompress(codec, buf, outLen) {
  switch (codec) {
    case 'UNCOMPRESSED': return buf;
    case 'SNAPPY': return snappyDecompress(buf);
    case 'GZIP': return zlib.gunzipSync(buf);
    case 'BROTLI': return zlib.brotliDecompressSync(buf);
    case 'LZ4_RAW': return lz4RawDecompress(buf, outLen);
    case 'ZSTD': if (typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(buf); throw new Error('ZSTD needs a newer VS Code runtime');
    default: throw new Error(`Codec ${codec} is not supported for preview`);
  }
}

// ------------------------------------------------------------------ level / value decoding
function bitWidth(max) { return max === 0 ? 0 : 32 - Math.clz32(max); }

/** RLE / bit-packed hybrid decoder. */
function readRleHybrid(buf, pos, end, width, count) {
  const out = new Int32Array(count); let n = 0;
  const byteWidth = (width + 7) >> 3;
  while (n < count && pos < end) {
    let header = 0; let shift = 0; let b;
    do { b = buf[pos++]; header += (b & 0x7f) * Math.pow(2, shift); shift += 7; } while (b & 0x80);
    if (header & 1) {
      const groups = Math.floor(header / 2); const total = groups * 8;
      let bitPos = 0; const start = pos;
      for (let i = 0; i < total && n < count; i++) {
        let v = 0;
        for (let k = 0; k < width; k++) {
          const byte = buf[start + ((bitPos + k) >> 3)];
          if (byte & (1 << ((bitPos + k) & 7))) v |= (1 << k);
        }
        bitPos += width; out[n++] = v;
      }
      pos = start + groups * width;
    } else {
      const run = Math.floor(header / 2); let v = 0;
      for (let k = 0; k < byteWidth; k++) v |= buf[pos++] << (8 * k);
      for (let i = 0; i < run && n < count; i++) out[n++] = v;
    }
  }
  return out;
}

function decodePlain(buf, pos, type, count, typeLength) {
  const out = new Array(count);
  switch (type) {
    case 'BOOLEAN': for (let i = 0; i < count; i++) out[i] = !!(buf[pos + (i >> 3)] & (1 << (i & 7))); break;
    case 'INT32': for (let i = 0; i < count; i++) { out[i] = buf.readInt32LE(pos); pos += 4; } break;
    case 'INT64': for (let i = 0; i < count; i++) { const v = buf.readBigInt64LE(pos); pos += 8; out[i] = (v <= 9007199254740991n && v >= -9007199254740991n) ? Number(v) : v; } break;
    case 'INT96': for (let i = 0; i < count; i++) { const nanos = buf.readBigInt64LE(pos); const day = buf.readInt32LE(pos + 8); pos += 12; out[i] = { int96: true, ms: (day - 2440588) * 86400000 + Number(nanos / 1000000n) }; } break;
    case 'FLOAT': for (let i = 0; i < count; i++) { out[i] = buf.readFloatLE(pos); pos += 4; } break;
    case 'DOUBLE': for (let i = 0; i < count; i++) { out[i] = buf.readDoubleLE(pos); pos += 8; } break;
    case 'BYTE_ARRAY': for (let i = 0; i < count; i++) { const l = buf.readUInt32LE(pos); pos += 4; out[i] = buf.subarray(pos, pos + l); pos += l; } break;
    case 'FIXED_LEN_BYTE_ARRAY': for (let i = 0; i < count; i++) { out[i] = buf.subarray(pos, pos + typeLength); pos += typeLength; } break;
    default: throw new Error('Unsupported type ' + type);
  }
  return out;
}

function bytesToBigInt(b) {
  let v = 0n; for (const x of b) v = (v << 8n) | BigInt(x);
  if (b.length && (b[0] & 0x80)) v -= 1n << BigInt(b.length * 8);
  return v;
}
function scaleDecimal(v, scale) {
  const neg = v < 0n; let s = (neg ? -v : v).toString();
  if (scale > 0) { s = s.padStart(scale + 1, '0'); s = s.slice(0, -scale) + '.' + s.slice(-scale); }
  return (neg ? '-' : '') + s;
}

/** Convert a physical value to a display/analysis value using logical / converted type info. */
function convert(v, col) {
  if (v === null || v === undefined) return null;
  const lt = col.logical ? col.logical.type : null; const ct = col.converted;
  if (v && v.int96) return new Date(v.ms).toISOString().replace('.000Z', 'Z');
  if (lt === 'DECIMAL' || ct === 'DECIMAL') {
    const scale = col.logical && col.logical.scale !== undefined ? col.logical.scale : (col.scale || 0);
    const big = Buffer.isBuffer(v) || v instanceof Uint8Array ? bytesToBigInt(v) : BigInt(v);
    return Number(scaleDecimal(big, scale));
  }
  if (lt === 'DATE' || ct === 'DATE') return new Date(Number(v) * 86400000).toISOString().slice(0, 10);
  if (lt === 'TIMESTAMP' || ct === 'TIMESTAMP_MILLIS' || ct === 'TIMESTAMP_MICROS') {
    const unit = col.logical && col.logical.unit ? col.logical.unit : (ct === 'TIMESTAMP_MICROS' ? 'MICROS' : 'MILLIS');
    const big = typeof v === 'bigint' ? v : BigInt(v);
    const ms = unit === 'MILLIS' ? Number(big) : unit === 'MICROS' ? Number(big / 1000n) : Number(big / 1000000n);
    const d = new Date(ms); return isNaN(d) ? String(v) : d.toISOString().replace('.000Z', 'Z');
  }
  if (lt === 'UUID' && (Buffer.isBuffer(v) || v instanceof Uint8Array)) { const h = Buffer.from(v).toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    if (lt === 'STRING' || lt === 'JSON' || lt === 'ENUM' || ct === 'UTF8' || ct === 'JSON' || ct === 'ENUM' || col.type === 'BYTE_ARRAY') {
      const s = Buffer.from(v).toString('utf8');
      if (lt === 'STRING' || ct === 'UTF8' || lt === 'JSON' || lt === 'ENUM' || ct === 'ENUM' || ct === 'JSON' || !/[\u0000-\u0008�]/.test(s)) return s;
    }
    return '0x' + Buffer.from(v).toString('hex').slice(0, 64);
  }
  if (typeof v === 'bigint') return v.toString();
  return v;
}

function statValue(bytes, col) {
  if (!bytes || !bytes.length) return null;
  const b = Buffer.from(bytes);
  try {
    switch (col.type) {
      case 'INT32': return convert(b.readInt32LE(0), col);
      case 'INT64': { const v = b.readBigInt64LE(0); return convert(v >= -9007199254740991n && v <= 9007199254740991n && !(col.logical && col.logical.type === 'TIMESTAMP') ? Number(v) : v, col); }
      case 'FLOAT': return b.readFloatLE(0);
      case 'DOUBLE': return b.readDoubleLE(0);
      case 'BOOLEAN': return !!b[0];
      case 'INT96': return null;
      default: return convert(b, col);
    }
  } catch (_) { return null; }
}

/** Decode up to `limit` values of one flat column chunk. Returns array with nulls. */
function readColumnChunk(fd, cc, col, limit) {
  const m = cc.meta;
  const start = m.dictionaryPageOffset && m.dictionaryPageOffset > 0 && m.dictionaryPageOffset < m.dataPageOffset ? m.dictionaryPageOffset : m.dataPageOffset;
  const total = m.compressed; // total_compressed_size covers every page (dictionary + data) including headers
  const buf = Buffer.alloc(total); fs.readSync(fd, buf, 0, total, start);
  const values = []; let dict = null; let pos = 0;
  const maxDef = col.maxDef;
  while (pos < buf.length && values.length < Math.min(limit, m.numValues)) {
    const tr = new ThriftReader(buf, pos);
    const ph = tr.struct(); pos = tr.pos;
    const type = ph[1]; const uncompressedSize = ph[2]; const compressedSize = ph[3];
    const pageBuf = buf.subarray(pos, pos + compressedSize); pos += compressedSize;
    if (type === 2) { // dictionary page
      const dph = ph[7] || {}; const data = decompress(m.codec, pageBuf, uncompressedSize);
      dict = decodePlain(data, 0, col.type, dph[1], col.typeLength); continue;
    }
    if (type !== 0 && type !== 3) continue; // index pages etc.
    let numValues; let encoding; let defLevels = null; let valuesBuf; let vpos = 0;
    if (type === 0) {
      const dh = ph[5]; numValues = dh[1]; encoding = dh[2];
      const data = decompress(m.codec, pageBuf, uncompressedSize);
      let p = 0;
      if (col.maxRep > 0) { const l = data.readUInt32LE(p); p += 4 + l; }
      if (maxDef > 0) { const l = data.readUInt32LE(p); p += 4; defLevels = readRleHybrid(data, p, p + l, bitWidth(maxDef), numValues); p += l; }
      valuesBuf = data; vpos = p;
    } else {
      const dh = ph[8]; numValues = dh[1]; encoding = dh[4];
      const dl = dh[5] || 0; const rl = dh[6] || 0; const compressed = dh[7] === undefined ? true : dh[7];
      if (maxDef > 0 && dl) defLevels = readRleHybrid(pageBuf, rl, rl + dl, bitWidth(maxDef), numValues);
      const rest = pageBuf.subarray(rl + dl);
      valuesBuf = compressed && m.codec !== 'UNCOMPRESSED' ? decompress(m.codec, rest, uncompressedSize - rl - dl) : rest; vpos = 0;
    }
    const nonNull = defLevels ? defLevels.reduce((a, d) => a + (d === maxDef ? 1 : 0), 0) : numValues;
    let decoded;
    const enc = ENCODINGS[encoding];
    if (enc === 'PLAIN') decoded = decodePlain(valuesBuf, vpos, col.type, nonNull, col.typeLength);
    else if (enc === 'PLAIN_DICTIONARY' || enc === 'RLE_DICTIONARY') {
      if (!dict) throw new Error('Dictionary page missing');
      const w = valuesBuf[vpos];
      const idx = readRleHybrid(valuesBuf, vpos + 1, valuesBuf.length, w, nonNull);
      decoded = new Array(nonNull); for (let i = 0; i < nonNull; i++) decoded[i] = dict[idx[i]];
    } else if (enc === 'RLE' && col.type === 'BOOLEAN') {
      const l = valuesBuf.readUInt32LE(vpos);
      const bits = readRleHybrid(valuesBuf, vpos + 4, vpos + 4 + l, 1, nonNull); decoded = Array.from(bits, (x) => !!x);
    } else throw new Error(`Encoding ${enc} is not supported for preview`);
    let k = 0;
    for (let i = 0; i < numValues && values.length < limit; i++) {
      if (defLevels && defLevels[i] !== maxDef) values.push(null); else values.push(convert(decoded[k++], col));
    }
  }
  return values;
}

/**
 * Read a Parquet file: metadata + (optionally) a row preview of flat columns.
 * @returns {{meta, columns:[{name,type,...}], rows:any[][], previewErrors:{}}}
 */
function readParquet(file, opts = {}) {
  const maxRows = opts.maxRows === undefined ? 10000 : opts.maxRows;
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const meta = readFooter(fd, size);
    meta.fileSize = size;
    const leaves = meta.schema.leaves;
    const columns = leaves.map((l) => ({ name: l.path.join('.'), path: l.path, type: l.type, logical: l.logical, converted: l.converted, repetition: l.repetition, flat: l.flat, maxDef: l.maxDef, maxRep: l.maxRep, typeLength: l.typeLength, scale: l.scale, precision: l.precision }));
    const data = columns.map(() => []);
    const errors = {};
    if (maxRows > 0) {
      let rowsSoFar = 0;
      for (const rg of meta.rowGroups) {
        if (rowsSoFar >= maxRows) break;
        const need = Math.min(rg.numRows, maxRows - rowsSoFar);
        columns.forEach((col, ci) => {
          const cc = rg.columns.find((c) => c.meta.path.join('.') === col.name);
          if (!col.flat) { errors[col.name] = errors[col.name] || 'Nested/repeated column: shown in schema, not previewed'; for (let i = 0; i < need; i++) data[ci].push(undefined); return; }
          if (!cc || cc.filePath) { errors[col.name] = 'Column chunk stored externally'; for (let i = 0; i < need; i++) data[ci].push(undefined); return; }
          if (errors[col.name] && errors[col.name] !== true) { for (let i = 0; i < need; i++) data[ci].push(undefined); return; }
          try {
            const vals = readColumnChunk(fd, cc, col, need);
            for (let i = 0; i < need; i++) data[ci].push(i < vals.length ? vals[i] : null);
          } catch (e) { errors[col.name] = e.message; for (let i = 0; i < need; i++) data[ci].push(undefined); }
        });
        rowsSoFar += need;
      }
    }
    // decode statistics for display
    meta.rowGroups.forEach((rg) => rg.columns.forEach((cc) => {
      const col = columns.find((c) => c.name === cc.meta.path.join('.'));
      const st = cc.meta.statistics;
      if (st && col) { st.minValue = statValue(st.min, col); st.maxValue = statValue(st.max, col); delete st.min; delete st.max; }
    }));
    const nrows = data.length ? data[0].length : 0;
    const rows = new Array(nrows);
    for (let r = 0; r < nrows; r++) { const row = new Array(columns.length); for (let c = 0; c < columns.length; c++) row[c] = data[c][r]; rows[r] = row; }
    return { meta, columns, rows, previewErrors: errors };
  } finally { fs.closeSync(fd); }
}

function displayType(col) {
  if (col.logical) {
    const l = col.logical;
    if (l.type === 'DECIMAL') return `decimal(${l.precision},${l.scale})`;
    if (l.type === 'TIMESTAMP') return `timestamp[${(l.unit || '').toLowerCase()}${l.utc ? ', UTC' : ''}]`;
    if (l.type === 'INTEGER') return `${l.signed ? 'int' : 'uint'}${l.bitWidth}`;
    return l.type.toLowerCase();
  }
  if (col.converted) return col.converted === 'UTF8' ? 'string' : col.converted === 'DECIMAL' ? `decimal(${col.precision},${col.scale})` : col.converted.toLowerCase();
  return { BOOLEAN: 'boolean', INT32: 'int32', INT64: 'int64', INT96: 'timestamp (int96)', FLOAT: 'float', DOUBLE: 'double', BYTE_ARRAY: 'binary', FIXED_LEN_BYTE_ARRAY: 'fixed_len_binary' }[col.type] || String(col.type);
}

module.exports = { readParquet, readFooter, snappyDecompress, lz4RawDecompress, readRleHybrid, ThriftReader, displayType, scaleDecimal };
