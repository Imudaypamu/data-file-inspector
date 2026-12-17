'use strict';
/**
 * CSV / TSV / JSON / JSON Lines readers and a column profiler.
 * All readers return { columns: [{name,type}], rows: any[][] }.
 */

/** Detect delimiter by consistency of field counts across the first lines (quote-aware). */
function detectDelimiter(text) {
  const sample = text.slice(0, 64 * 1024).split(/\r?\n/).filter((l) => l.trim()).slice(0, 25);
  const candidates = [',', '\t', ';', '|'];
  let best = ','; let bestScore = -1;
  for (const d of candidates) {
    const counts = sample.map((l) => splitLine(l, d).length);
    if (!counts.length) continue;
    const mode = counts.sort((a, b) => counts.filter((x) => x === b).length - counts.filter((x) => x === a).length)[0];
    const consistent = counts.filter((c) => c === mode).length / counts.length;
    const score = mode > 1 ? consistent * 100 + mode : 0;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}
function splitLine(line, d) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === d) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

/** RFC 4180 parser supporting quoted newlines. Stops after maxRows data rows. */
function parseCsv(text, opts = {}) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const d = opts.delimiter || detectDelimiter(text);
  const max = opts.maxRows || Infinity;
  const rows = []; let row = []; let cur = ''; let q = false; let i = 0; const n = text.length;
  let truncated = false;
  while (i < n) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i += 2; continue; } q = false; i++; continue; }
      cur += c; i++; continue;
    }
    if (c === '"' && cur === '') { q = true; i++; continue; }
    if (c === d) { row.push(cur); cur = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(cur); cur = '';
      if (!(row.length === 1 && row[0] === '')) rows.push(row);
      row = [];
      if (c === '\r' && text[i + 1] === '\n') i++;
      i++;
      if (rows.length > max) { truncated = true; break; }
      continue;
    }
    cur += c; i++;
  }
  if (!truncated && (cur !== '' || row.length)) { row.push(cur); rows.push(row); }
  if (!rows.length) return { columns: [], rows: [], delimiter: d, truncated: false };
  const header = opts.header !== undefined ? opts.header : looksLikeHeader(rows);
  const width = Math.max(...rows.slice(0, 1000).map((r) => r.length));
  const names = header ? uniqueNames(rows[0], width) : Array.from({ length: width }, (_, k) => `column_${k + 1}`);
  const data = (header ? rows.slice(1) : rows).slice(0, max);
  return { columns: names.map((name) => ({ name })), rows: data, delimiter: d, header, truncated: truncated || (header ? rows.length - 1 : rows.length) > max };
}
function looksLikeHeader(rows) {
  if (rows.length < 2) return true;
  const first = rows[0]; const second = rows[1];
  const isNum = (s) => s !== '' && !isNaN(Number(s));
  const firstNums = first.filter(isNum).length; const secondNums = second.filter(isNum).length;
  if (firstNums === 0 && secondNums > 0) return true;
  if (firstNums > 0) return false;
  return new Set(first).size === first.length;
}
function uniqueNames(names, width) {
  const seen = new Map(); const out = [];
  for (let k = 0; k < width; k++) {
    let n = (names[k] || '').trim() || `column_${k + 1}`;
    if (seen.has(n)) { const c = seen.get(n) + 1; seen.set(n, c); n = `${n}_${c}`; } else seen.set(n, 1);
    out.push(n);
  }
  return out;
}

/** Flatten nested objects to dot paths (arrays kept as JSON). */
function flatten(obj, prefix, out, depth) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? prefix + '.' + k : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 6) flatten(v, key, out, depth + 1);
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}

function parseJson(text, opts = {}) {
  const max = opts.maxRows || Infinity;
  const t = text.trim(); let records = []; let format = 'json';
  if (t.startsWith('[')) records = JSON.parse(t);
  else if (t.startsWith('{') && !/\}\s*\r?\n\s*\{/.test(t.slice(0, 200000))) {
    const obj = JSON.parse(t);
    const arrKey = Object.keys(obj).find((k) => Array.isArray(obj[k]) && obj[k].length && typeof obj[k][0] === 'object');
    records = arrKey ? obj[arrKey] : [obj]; if (arrKey) format = `json (.${arrKey})`;
  } else {
    format = 'jsonl'; let bad = 0;
    for (const line of t.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); } catch (_) { bad++; }
      if (records.length >= max) break;
    }
    if (!records.length && bad) throw new Error('No valid JSON lines found');
  }
  const truncated = records.length > max;
  records = records.slice(0, max);
  const flat = records.map((r) => (r && typeof r === 'object' && !Array.isArray(r) ? flatten(r, '', {}, 0) : { value: r }));
  const names = []; const seen = new Set();
  for (const r of flat) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); names.push(k); }
  const rows = flat.map((r) => names.map((n) => (n in r ? r[n] : null)));
  return { columns: names.map((name) => ({ name })), rows, format, truncated };
}

// ------------------------------------------------------------------ profiling
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const INT_RE = /^[+-]?\d+$/;
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const BOOL_RE = /^(true|false|TRUE|FALSE|True|False)$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const NULLS = new Set(['', 'null', 'NULL', 'None', 'NaN', 'nan', 'N/A', 'n/a', '\\N']);

function inferType(values) {
  let ints = 0; let nums = 0; let bools = 0; let dates = 0; let ts = 0; let strs = 0; let n = 0; let objs = 0;
  let intMax = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') { n++; if (Number.isInteger(v)) { ints++; intMax = Math.max(intMax, Math.abs(v)); } else nums++; continue; }
    if (typeof v === 'bigint') { n++; ints++; intMax = Infinity; continue; }
    if (typeof v === 'boolean') { n++; bools++; continue; }
    if (typeof v === 'object') { n++; objs++; continue; }
    const s = String(v).trim();
    if (NULLS.has(s)) continue;
    n++;
    if (INT_RE.test(s) && s.length < 19) { ints++; intMax = Math.max(intMax, Math.abs(+s)); }
    else if (NUM_RE.test(s)) nums++;
    else if (BOOL_RE.test(s)) bools++;
    else if (DATE_RE.test(s)) dates++;
    else if (TS_RE.test(s)) ts++;
    else strs++;
  }
  if (!n) return 'null';
  if (objs) return 'string';
  if (ints === n) return intMax > 2147483647 ? 'bigint' : 'int';
  if (ints + nums === n) return 'double';
  if (bools === n) return 'boolean';
  if (dates === n) return 'date';
  if (dates + ts === n) return 'timestamp';
  return 'string';
}

function isNullish(v) { return v === null || v === undefined || (typeof v === 'string' && NULLS.has(v.trim())); }

function profileColumn(name, values, declaredType) {
  const type = declaredType || inferType(values);
  const total = values.length;
  let nulls = 0; const freq = new Map(); let distinctCapped = false;
  const numsArr = []; let minS = null; let maxS = null; let lenSum = 0; let lenN = 0; let emails = 0;
  for (const raw of values) {
    if (raw === undefined) { nulls++; continue; }
    if (isNullish(raw)) { nulls++; continue; }
    const key = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
    if (freq.size < 50000 || freq.has(key)) freq.set(key, (freq.get(key) || 0) + 1); else distinctCapped = true;
    if (type === 'int' || type === 'bigint' || type === 'double') { const x = typeof raw === 'number' ? raw : Number(raw); if (isFinite(x)) numsArr.push(x); }
    else {
      if (minS === null || key < minS) minS = key; if (maxS === null || key > maxS) maxS = key;
      lenSum += key.length; lenN++; if (type === 'string' && EMAIL_RE.test(key)) emails++;
    }
  }
  const p = { name, type, count: total, nulls, nullPct: total ? nulls / total : 0, distinct: freq.size, distinctCapped, unique: freq.size === total - nulls && total - nulls > 0 };
  if (numsArr.length) {
    let sum = 0; let mn = Infinity; let mx = -Infinity;
    for (const x of numsArr) { sum += x; if (x < mn) mn = x; if (x > mx) mx = x; }
    const mean = sum / numsArr.length; let sq = 0; for (const x of numsArr) sq += (x - mean) ** 2;
    const sorted = Float64Array.from(numsArr).sort();
    const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(f * (sorted.length - 1)))];
    const zeros = numsArr.filter((x) => x === 0).length; const negatives = numsArr.filter((x) => x < 0).length;
    const bins = 20; const w = (mx - mn) / bins || 1; const hist = new Array(bins).fill(0);
    for (const x of numsArr) hist[Math.min(bins - 1, Math.floor((x - mn) / w))]++;
    Object.assign(p, { min: mn, max: mx, mean, std: Math.sqrt(sq / numsArr.length), p25: q(0.25), median: q(0.5), p75: q(0.75), sum, zeros, negatives, histogram: { min: mn, width: w, counts: hist } });
  } else { Object.assign(p, { min: minS, max: maxS, avgLength: lenN ? lenSum / lenN : 0 }); if (emails) p.emailPct = emails / Math.max(1, total - nulls); }
  p.top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count }));
  const quality = [];
  if (p.nullPct > 0.5) quality.push({ severity: 'warning', text: `${(p.nullPct * 100).toFixed(0)}% missing values` });
  if (p.distinct === 1 && total > 1) quality.push({ severity: 'info', text: 'Constant column (single value)' });
  if (type === 'string' && p.distinct > 0 && values.some((v) => typeof v === 'string' && v !== v.trim() && v.trim())) quality.push({ severity: 'info', text: 'Leading/trailing whitespace' });
  if (type === 'string' && !distinctCapped && p.distinct > 1 && p.distinct < total - nulls) {
    const lower = new Set([...freq.keys()].map((k) => k.toLowerCase().trim()));
    if (lower.size < p.distinct) quality.push({ severity: 'info', text: `${p.distinct - lower.size} values differ only by case/whitespace` });
  }
  p.quality = quality;
  return p;
}

function profile(columns, rows) {
  return columns.map((c, ci) => profileColumn(c.name, rows.map((r) => r[ci]), c.declaredType));
}

module.exports = { parseCsv, parseJson, detectDelimiter, inferType, profile, profileColumn, flatten };
