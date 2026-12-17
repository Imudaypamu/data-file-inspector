'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { test, run, assert } = require('./harness');
const { readParquet, snappyDecompress, readRleHybrid, scaleDecimal } = require('../lib/parquet');
const { parseCsv, parseJson, inferType, profile } = require('../lib/tabular');

const FX = path.join(__dirname, 'fixtures');
const expected = JSON.parse(fs.readFileSync(path.join(FX, 'expected.json'), 'utf8'));
const COLS = ['id', 'name', 'amount', 'qty', 'active', 'created', 'day', 'price'];

function checkFile(file) {
  const r = readParquet(path.join(FX, file), { maxRows: 5000 });
  assert.strictEqual(r.meta.numRows, expected.rows);
  assert.strictEqual(r.rows.length, expected.rows);
  assert.deepStrictEqual(r.columns.map((c) => c.name), COLS);
  assert.deepStrictEqual(r.previewErrors, {}, JSON.stringify(r.previewErrors));
  expected.sampleIdx.forEach((rowIdx, k) => {
    const exp = expected.first[k]; const row = r.rows[rowIdx];
    COLS.forEach((c, ci) => {
      let v = row[ci];
      if (c === 'created') v = Date.parse(v);
      if (c === 'amount' && v !== null) v = +v.toFixed(3);
      assert.deepStrictEqual(v, exp[c], `${file} row ${rowIdx} col ${c}: ${row[ci]} vs ${exp[c]}`);
    });
  });
  return r;
}

for (const f of ['snappy_v1.parquet', 'gzip_v2.parquet', 'lz4raw_v2.parquet', 'brotli_plain.parquet', 'uncompressed_plain_v2.parquet']) {
  test(`parquet ${f} decodes exactly`, () => checkFile(f));
}
test('parquet zstd (when runtime supports zstd)', () => {
  if (typeof zlib.zstdDecompressSync !== 'function') { const r = readParquet(path.join(FX, 'zstd_v1.parquet')); assert.ok(Object.keys(r.previewErrors).length); return; }
  checkFile('zstd_v1.parquet');
});

test('parquet metadata: row groups, codecs, stats, kv', () => {
  const r = readParquet(path.join(FX, 'snappy_v1.parquet'), { maxRows: 0 });
  assert.strictEqual(r.meta.rowGroups.length, 3);
  const c0 = r.meta.rowGroups[0].columns[0].meta;
  assert.strictEqual(c0.codec, 'SNAPPY');
  assert.strictEqual(r.meta.rowGroups[0].columns[0].meta.statistics.minValue, 1);
  assert.strictEqual(r.meta.rowGroups[0].columns[0].meta.statistics.maxValue, 400);
  assert.ok(r.meta.keyValue.some((k) => k.key === 'ARROW:schema'));
  assert.ok(/parquet-cpp/.test(r.meta.createdBy));
});

test('parquet INT96 timestamps', () => {
  const r = readParquet(path.join(FX, 'int96.parquet'));
  assert.strictEqual(Date.parse(r.rows[0][0]), expected.int96_first_ms);
});

test('parquet nested columns are listed but not previewed', () => {
  const r = readParquet(path.join(FX, 'nested.parquet'));
  assert.ok(r.columns.some((c) => c.name === 'tags.list.element' || c.name.startsWith('tags')));
  assert.ok(r.columns.some((c) => c.name === 'addr.city'));
  assert.deepStrictEqual(r.rows.map((x) => x[0]), [1, 2, 3]);
  assert.ok(Object.keys(r.previewErrors).length >= 2);
});

test('rejects non-parquet', () => {
  assert.throws(() => readParquet(path.join(FX, 'expected.json')), /Not a Parquet file/);
});

test('snappy literal + copy', () => {
  // "abcabcabcabc" -> len 12, literal "abc", copy offset 3 len 9
  const buf = Buffer.from([12, 0x08, 0x61, 0x62, 0x63, ((9 - 4) << 2) | 1, 3]);
  assert.strictEqual(snappyDecompress(buf).toString(), 'abcabcabcabc');
});

test('rle hybrid run + bitpacked', () => {
  const rle = readRleHybrid(Buffer.from([0x08, 0x01]), 0, 2, 1, 4); // run of 4 ones
  assert.deepStrictEqual(Array.from(rle), [1, 1, 1, 1]);
  const bp = readRleHybrid(Buffer.from([0x03, 0b10101010]), 0, 2, 1, 8);
  assert.deepStrictEqual(Array.from(bp), [0, 1, 0, 1, 0, 1, 0, 1]);
});

test('decimal scaling', () => {
  assert.strictEqual(scaleDecimal(12345n, 2), '123.45');
  assert.strictEqual(scaleDecimal(-5n, 3), '-0.005');
});

test('csv with quotes, newlines, delimiter detection', () => {
  const r = parseCsv('id;name;note\n1;"Smith; John";"multi\nline"\n2;Ann;""\n');
  assert.strictEqual(r.delimiter, ';');
  assert.strictEqual(r.rows.length, 2);
  assert.strictEqual(r.rows[0][1], 'Smith; John');
  assert.strictEqual(r.rows[0][2], 'multi\nline');
});

test('json array, jsonl and nested flatten', () => {
  const a = parseJson('[{"a":1,"b":{"c":2}},{"a":3,"d":[1,2]}]');
  assert.deepStrictEqual(a.columns.map((c) => c.name), ['a', 'b.c', 'd']);
  const l = parseJson('{"x":1}\n{"x":2}\n');
  assert.strictEqual(l.format, 'jsonl'); assert.strictEqual(l.rows.length, 2);
});

test('type inference and profiling', () => {
  assert.strictEqual(inferType(['1', '2', '']), 'int');
  assert.strictEqual(inferType(['1.5', '2']), 'double');
  assert.strictEqual(inferType(['2024-01-01', '2024-02-01']), 'date');
  assert.strictEqual(inferType(['2024-01-01T10:00:00Z']), 'timestamp');
  const p = profile([{ name: 'n' }, { name: 's' }], [['1', 'a'], ['3', 'A '], ['', 'b'], ['5', 'a']]);
  assert.strictEqual(p[0].type, 'int'); assert.strictEqual(p[0].nulls, 1); assert.strictEqual(p[0].mean, 3);
  assert.strictEqual(p[1].top[0].value, 'a');
  assert.ok(p[1].quality.length >= 1);
});

test('sample orders.parquet loads', () => {
  const r = readParquet(path.join(__dirname, '..', 'samples', 'orders.parquet'));
  assert.strictEqual(r.rows.length, 5000);
  const pr = profile(r.columns, r.rows);
  assert.ok(pr.find((c) => c.name === 'amount').nulls > 0);
});

run();
