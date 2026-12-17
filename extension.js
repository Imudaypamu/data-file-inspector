'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { readParquet, displayType } = require('./lib/parquet');
const { parseCsv, parseJson, profile } = require('./lib/tabular');
const { createPanel, attachPanel, openUntitled } = require('./lib/panel');

const SECTION = 'dataInspector';
const cfg = () => vscode.workspace.getConfiguration(SECTION);

const SPARK_TYPES = { int: 'IntegerType()', bigint: 'LongType()', double: 'DoubleType()', boolean: 'BooleanType()', date: 'DateType()', timestamp: 'TimestampType()', string: 'StringType()', null: 'StringType()' };
const SQL_TYPES = { int: 'INT', bigint: 'BIGINT', double: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP', string: 'STRING', null: 'STRING' };

function parquetLogical(col) {
  const t = displayType(col);
  if (/^decimal/.test(t)) return { spark: `DecimalType(${col.logical ? col.logical.precision : col.precision}, ${col.logical ? col.logical.scale : col.scale})`, sql: t.toUpperCase(), kind: 'double' };
  if (/^timestamp/.test(t)) return { spark: 'TimestampType()', sql: 'TIMESTAMP', kind: 'timestamp' };
  if (t === 'date') return { spark: 'DateType()', sql: 'DATE', kind: 'date' };
  if (t === 'string' || t === 'json' || t === 'enum' || t === 'uuid') return { spark: 'StringType()', sql: 'STRING', kind: 'string' };
  if (t === 'boolean') return { spark: 'BooleanType()', sql: 'BOOLEAN', kind: 'boolean' };
  if (t === 'int64' || t === 'int64' || /int64|uint32/.test(t)) return { spark: 'LongType()', sql: 'BIGINT', kind: 'bigint' };
  if (/int(8|16|32)|^int32$/.test(t)) return { spark: /int8/.test(t) ? 'ByteType()' : /int16/.test(t) ? 'ShortType()' : 'IntegerType()', sql: /int8/.test(t) ? 'TINYINT' : /int16/.test(t) ? 'SMALLINT' : 'INT', kind: 'int' };
  if (t === 'float') return { spark: 'FloatType()', sql: 'FLOAT', kind: 'double' };
  if (t === 'double') return { spark: 'DoubleType()', sql: 'DOUBLE', kind: 'double' };
  if (/binary/.test(t)) return { spark: 'BinaryType()', sql: 'BINARY', kind: 'string' };
  return { spark: 'StringType()', sql: 'STRING', kind: 'string' };
}

/** Load any supported file into the common dataset shape used by the dashboard. */
function load(file) {
  const ext = path.extname(file).toLowerCase();
  const maxRows = cfg().get('maxRows') || 20000;
  const stat = fs.statSync(file);
  const base = { file, name: path.basename(file), size: stat.size, modified: stat.mtimeMs };
  if (ext === '.parquet' || ext === '.parq') {
    const r = readParquet(file, { maxRows });
    const columns = r.columns.map((c) => { const m = parquetLogical(c); return { name: c.name, physical: c.type, display: displayType(c), nullable: c.repetition !== 'REQUIRED', flat: c.flat, declaredType: m.kind, spark: m.spark, sql: m.sql }; });
    const profiles = profile(columns, r.rows);
    profiles.forEach((p, i) => { if (!columns[i].flat) { p.type = columns[i].display; p.nested = true; } });
    return { ...base, format: 'parquet', columns, profiles, rows: r.rows, totalRows: r.meta.numRows, truncated: r.meta.numRows > r.rows.length, previewErrors: r.previewErrors, parquet: summarizeParquet(r.meta) };
  }
  const maxBytes = (cfg().get('maxFileSizeMB') || 512) * 1024 * 1024;
  if (stat.size > maxBytes) throw new Error(`File is ${(stat.size / 1048576).toFixed(0)} MB, above dataInspector.maxFileSizeMB (${maxBytes / 1048576} MB).`);
  const text = fs.readFileSync(file, 'utf8');
  let r; let format;
  if (ext === '.json' || ext === '.jsonl' || ext === '.ndjson') { r = parseJson(text, { maxRows }); format = r.format; }
  else { r = parseCsv(text, { maxRows, delimiter: ext === '.tsv' || ext === '.tab' ? '\t' : undefined }); format = { ',': 'csv', '\t': 'tsv', ';': 'csv (;)', '|': 'psv (|)' }[r.delimiter] || 'csv'; }
  const profiles = profile(r.columns, r.rows);
  const columns = r.columns.map((c, i) => ({ name: c.name, display: profiles[i].type, nullable: profiles[i].nulls > 0, flat: true, spark: SPARK_TYPES[profiles[i].type], sql: SQL_TYPES[profiles[i].type] }));
  const estTotal = r.truncated ? Math.round(r.rows.length * (stat.size / Math.max(1, text.length))) : r.rows.length;
  return { ...base, format, columns, profiles, rows: r.rows, totalRows: r.truncated ? null : r.rows.length, estimatedRows: estTotal, truncated: r.truncated, previewErrors: {}, delimiter: r.delimiter, header: r.header };
}

function summarizeParquet(meta) {
  const colAgg = new Map();
  meta.rowGroups.forEach((rg) => rg.columns.forEach((cc) => {
    const k = cc.meta.path.join('.');
    const a = colAgg.get(k) || { path: k, type: cc.meta.type, codec: cc.meta.codec, encodings: new Set(), compressed: 0, uncompressed: 0, values: 0, nulls: 0, nullsKnown: true, min: null, max: null };
    a.compressed += cc.meta.compressed; a.uncompressed += cc.meta.uncompressed; a.values += cc.meta.numValues;
    cc.meta.encodings.forEach((e) => a.encodings.add(e));
    const st = cc.meta.statistics;
    if (st && st.nullCount !== null) a.nulls += st.nullCount; else a.nullsKnown = false;
    if (st && st.minValue !== null && st.minValue !== undefined && (a.min === null || st.minValue < a.min)) a.min = st.minValue;
    if (st && st.maxValue !== null && st.maxValue !== undefined && (a.max === null || st.maxValue > a.max)) a.max = st.maxValue;
    colAgg.set(k, a);
  }));
  return {
    version: meta.version, createdBy: meta.createdBy, numRows: meta.numRows, fileSize: meta.fileSize, footerLength: meta.footerLength,
    rowGroups: meta.rowGroups.map((rg) => ({ index: rg.index, numRows: rg.numRows, totalByteSize: rg.totalByteSize, compressed: rg.totalCompressedSize || rg.columns.reduce((a, c) => a + c.meta.compressed, 0) })),
    columns: [...colAgg.values()].map((a) => ({ ...a, encodings: [...a.encodings], ratio: a.compressed ? a.uncompressed / a.compressed : 1, nulls: a.nullsKnown ? a.nulls : null })),
    keyValue: meta.keyValue.map((kv) => ({ key: kv.key, value: kv.key === 'ARROW:schema' ? `(base64 Arrow schema, ${kv.value.length} chars)` : prettyJson(kv.value) }))
  };
}
function prettyJson(s) { try { return JSON.stringify(JSON.parse(s), null, 2); } catch (_) { return s; } }

function toTableName(file) { return path.basename(file).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_').toLowerCase(); }

function generate(kind, data) {
  const cols = data.columns; const table = toTableName(data.file);
  const ident = (n) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : '`' + n.replace(/`/g, '``') + '`');
  if (kind === 'pyspark') {
    const body = cols.map((c) => `    StructField(${JSON.stringify(c.name)}, ${c.spark || 'StringType()'}, ${c.nullable ? 'True' : 'False'}),`).join('\n');
    const types = [...new Set(['StructType', 'StructField'].concat(cols.map((c) => (c.spark || 'StringType()').replace(/\(.*$/, ''))))].sort().join(', ');
    const reader = data.format === 'parquet' ? `spark.read.schema(${table}_schema).parquet("s3://your-bucket/path/")` : data.format.startsWith('json') ? `spark.read.schema(${table}_schema).json("s3://your-bucket/path/")`
      : `spark.read.schema(${table}_schema).option("header", ${data.header === false ? '"false"' : '"true"'})${data.delimiter && data.delimiter !== ',' ? `.option("sep", ${JSON.stringify(data.delimiter)})` : ''}.csv("s3://your-bucket/path/")`;
    return { language: 'python', content: `from pyspark.sql.types import ${types}\n\n# Generated by Data File Inspector from ${data.name}\n${table}_schema = StructType([\n${body}\n])\n\ndf = ${reader}\n` };
  }
  if (kind === 'athena') {
    const body = cols.map((c) => `  ${ident(c.name.replace(/\./g, '_'))} ${c.sql || 'STRING'}`).join(',\n');
    const fmt = data.format === 'parquet' ? "STORED AS PARQUET" : data.format.startsWith('json') ? "ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe'" : `ROW FORMAT DELIMITED FIELDS TERMINATED BY '${data.delimiter === '\t' ? '\\t' : data.delimiter || ','}'\nSTORED AS TEXTFILE`;
    const props = data.format === 'parquet' ? "TBLPROPERTIES ('parquet.compression'='SNAPPY')" : data.header === false ? '' : "TBLPROPERTIES ('skip.header.line.count'='1')";
    return { language: 'sql', content: `-- Generated by Data File Inspector from ${data.name} (Athena / Glue Data Catalog)\nCREATE EXTERNAL TABLE IF NOT EXISTS ${table} (\n${body}\n)\n${fmt}\nLOCATION 's3://your-bucket/path/'\n${props};\n` };
  }
  if (kind === 'sparkddl') return { language: 'sql', content: cols.map((c) => `${ident(c.name)} ${c.sql || 'STRING'}${c.nullable ? '' : ' NOT NULL'}`).join(', ') + '\n' };
  if (kind === 'csv') {
    const q = (v) => { if (v === null || v === undefined) return ''; const s = typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return { language: 'csv', content: [cols.map((c) => q(c.name)).join(',')].concat(data.rows.map((r) => r.map(q).join(','))).join('\n') };
  }
  if (kind === 'json') return { language: 'json', content: JSON.stringify(data.rows.slice(0, 1000).map((r) => Object.fromEntries(cols.map((c, i) => [c.name, r[i]]))), null, 2) };
  throw new Error('Unknown export ' + kind);
}

function serialize(data) {
  const display = cfg().get('gridRows') || 5000;
  const conv = (v) => (typeof v === 'bigint' ? v.toString() : v === undefined ? null : v);
  return { ...data, rows: data.rows.slice(0, display).map((r) => r.map(conv)), loadedRows: data.rows.length };
}

function showDataset(context, file, panel) {
  let data;
  const onMessage = async (msg, _p, post) => {
    if (msg.type === 'ready') post('data', serialize(data));
    else if (msg.type === 'generate') { const g = generate(msg.payload.kind, data); await openUntitled(g.content, g.language); }
    else if (msg.type === 'reload') { data = load(file); post('data', serialize(data)); }
    else if (msg.type === 'reveal') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
  };
  try { data = load(file); } catch (e) { vscode.window.showErrorMessage(`Data File Inspector: ${e.message}`); data = { file, name: path.basename(file), error: e.message, columns: [], profiles: [], rows: [] }; }
  const opts = { viewType: 'dataInspector.dashboard', key: file, title: `◫ ${path.basename(file)}`, script: 'app.js', onMessage };
  if (panel) attachPanel(context, panel, opts); else createPanel(context, opts);
}

class ParquetEditorProvider {
  constructor(context) { this.context = context; }
  openCustomDocument(uri) { return { uri, dispose() {} }; }
  resolveCustomEditor(document, panel) { showDataset(this.context, document.uri.fsPath, panel); }
}

function activate(context) {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('dataInspector.viewer', new ParquetEditorProvider(context), { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: true }),
    vscode.commands.registerCommand('dataInspector.open', async (uri) => {
      let target = uri && uri.fsPath ? uri.fsPath : null;
      if (!target && vscode.window.activeTextEditor) target = vscode.window.activeTextEditor.document.uri.fsPath;
      if (!target) {
        const pick = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Data files': ['parquet', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'txt'] } });
        if (!pick) return; target = pick[0].fsPath;
      }
      showDataset(context, target);
    }),
    vscode.commands.registerCommand('dataInspector.openSample', () => showDataset(context, path.join(context.extensionPath, 'samples', 'orders.parquet')))
  );
  return { load };
}
function deactivate() {}
module.exports = { activate, deactivate, load, generate };
