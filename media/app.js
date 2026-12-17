/* Data File Inspector dashboard */
(function () {
  const { h, clear, fmt, post, on, badge, hero, btn, kpis, card, empty, tabs, table } = UI;
  const app = document.getElementById('app');
  let D = null;
  const NUMERIC = new Set(['int', 'bigint', 'double']);

  on('data', (d) => { D = d; render(); });
  on('error', (e) => UI.toast(e.message));

  function cellText(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  function render() {
    clear(app);
    if (D.error) {
      app.appendChild(hero({ icon: '◫', title: D.name, subtitle: 'Data File Inspector' }));
      app.appendChild(h('div', { class: 'callout critical' }, h('b', null, 'Could not read this file: '), D.error));
      return;
    }
    const cells = D.profiles.reduce((a, p) => a + p.count, 0);
    const nulls = D.profiles.reduce((a, p) => a + p.nulls, 0);
    const issues = D.profiles.reduce((a, p) => a + p.quality.length, 0);
    const dupes = countDuplicates();
    app.appendChild(hero({
      icon: '◫', title: D.name, subtitle: D.file,
      meta: [D.format.toUpperCase(), fmt.bytes(D.size), `modified ${fmt.ago(D.modified)}`, D.truncated ? `profiled first ${fmt.num(D.loadedRows)} rows` : 'fully profiled'],
      actions: [btn('⟳ Reload', () => post('reload')), btn('{ } PySpark schema', () => post('generate', { kind: 'pyspark' }), { kind: 'primary' }), btn('Athena DDL', () => post('generate', { kind: 'athena' })),
        btn('⤓ CSV', () => post('generate', { kind: 'csv' })), btn('⤓ JSON', () => post('generate', { kind: 'json' }))]
    }));
    app.appendChild(kpis([
      { label: 'Rows', value: D.totalRows !== null && D.totalRows !== undefined ? fmt.compact(D.totalRows) : '~' + fmt.compact(D.estimatedRows), foot: D.truncated ? `${fmt.num(D.loadedRows)} loaded for preview` : 'all rows loaded' },
      { label: 'Columns', value: fmt.num(D.columns.length), foot: summarizeTypes() },
      { label: 'File size', value: fmt.bytes(D.size), foot: D.parquet ? `${D.parquet.rowGroups.length} row group(s)` : (D.delimiter ? `delimiter ${JSON.stringify(D.delimiter)}` : D.format) },
      { label: 'Completeness', value: fmt.pct(cells ? 1 - nulls / cells : 1, 1), status: cells && nulls / cells > 0.2 ? 'warning' : 'good', foot: `${fmt.compact(nulls)} missing cells` },
      { label: 'Duplicate rows', value: fmt.num(dupes), status: dupes ? 'warning' : 'good', foot: 'in loaded rows' },
      { label: 'Quality flags', value: fmt.num(issues), status: issues ? 'warning' : 'good', foot: 'see Quality tab' }
    ]));
    if (Object.keys(D.previewErrors || {}).length) {
      app.appendChild(h('div', { class: 'callout info' }, h('div', null, h('b', null, 'Some columns are not previewed. '), Object.entries(D.previewErrors).slice(0, 4).map(([k, v]) => `${k}: ${v}`).join(' · '))));
    }
    const host = h('div'); app.appendChild(host);
    const t = [
      { id: 'data', label: 'Data', count: D.rows.length, render: dataTab },
      { id: 'profile', label: 'Column profiles', count: D.columns.length, render: profileTab },
      { id: 'schema', label: 'Schema', render: schemaTab },
      { id: 'quality', label: 'Quality', count: issues, render: qualityTab }
    ];
    if (D.parquet) t.push({ id: 'parquet', label: 'Parquet internals', render: parquetTab });
    tabs(host, t, { key: 'main' });
  }

  function summarizeTypes() {
    const c = {}; D.profiles.forEach((p) => { c[p.type] = (c[p.type] || 0) + 1; });
    return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${v} ${k}`).join(' · ');
  }
  function countDuplicates() {
    const seen = new Set(); let d = 0;
    for (const r of D.rows) { const k = JSON.stringify(r); if (seen.has(k)) d++; else seen.add(k); }
    return d;
  }

  function dataTab(el) {
    const rows = D.rows.map((r, i) => { const o = { __i: i + 1 }; D.columns.forEach((c, ci) => { o['c' + ci] = r[ci]; }); return o; });
    const cols = [{ key: '__i', label: '#', num: true, width: '50px' }].concat(D.columns.map((c, ci) => {
      const numeric = NUMERIC.has(D.profiles[ci].type);
      return { key: 'c' + ci, label: c.name, num: numeric, render: (row) => { const v = cellText(row['c' + ci]); return v === null ? h('span', { class: 'subtle' }, 'null') : (v.length > 120 ? h('span', { title: v }, v.slice(0, 120) + '…') : v); },
        sortValue: (row) => { const v = row['c' + ci]; return v === null || v === undefined ? (numeric ? -Infinity : '') : numeric ? Number(v) : String(v); } };
    }));
    el.appendChild(h('div', { class: 'card mt-16' }, h('div', { class: 'card-body flush' }, table(rows, cols, { pageSize: 100, maxHeight: 640, placeholder: 'Search all cells…' }))));
    if (D.rows.length < D.loadedRows) el.appendChild(h('div', { class: 'muted mt-8' }, `Grid shows the first ${fmt.num(D.rows.length)} rows (setting dataInspector.gridRows). Profiles use all ${fmt.num(D.loadedRows)} loaded rows.`));
  }

  function profileCard(p, i) {
    const c = D.columns[i];
    const body = [];
    const stats = h('div', { class: 'kv', style: { fontSize: '12px' } });
    const add = (k, v) => { stats.appendChild(h('div', { class: 'k' }, k)); stats.appendChild(h('div', { class: 'v num' }, v)); };
    add('Missing', `${fmt.num(p.nulls)} (${fmt.pct(p.nullPct)})`);
    add('Distinct', (p.distinctCapped ? '≥ ' : '') + fmt.num(p.distinct) + (p.unique ? ' · unique' : ''));
    if (p.mean !== undefined) { const nf = (v) => (Number.isInteger(v) ? fmt.num(v) : fmt.num(v, 2)); add('Min / Max', `${nf(p.min)} / ${nf(p.max)}`); add('Mean ± σ', `${fmt.num(p.mean, 2)} ± ${fmt.num(p.std, 2)}`); add('Median', nf(p.median)); }
    else if (p.min !== null && p.min !== undefined) { add('Min', String(p.min).slice(0, 40)); add('Max', String(p.max).slice(0, 40)); if (p.avgLength && p.type === 'string') add('Avg length', fmt.num(p.avgLength, 1)); }
    body.push(h('div', { class: 'cell-bar', title: 'completeness', style: { marginBottom: '10px' } }, h('i', { style: { width: (100 - p.nullPct * 100).toFixed(1) + '%', background: p.nullPct > 0.5 ? 'var(--warning)' : 'var(--s3)' } })));
    body.push(stats);
    if (p.histogram) {
      const cats = p.histogram.counts.map((_, k) => fmt.compact(p.histogram.min + k * p.histogram.width));
      body.push(h('div', { class: 'mt-12' }, Charts.columns({ categories: cats, series: [{ name: 'Rows', values: p.histogram.counts, color: 'var(--s1)' }] }, { height: 120, fmt: fmt.compact })));
    } else if (p.top && p.top.length && p.distinct <= Math.max(20, (p.count - p.nulls) * 0.5)) {
      body.push(h('div', { class: 'mt-12' }, Charts.hbars(p.top.slice(0, 6).map((t) => ({ label: t.value === '' ? '(empty)' : t.value, value: t.count, color: 'var(--s7)' })), { labelWidth: '55%', valueLabel: 'Rows', fmt: fmt.compact })));
    }
    p.quality.forEach((q) => body.push(h('div', { class: 'mt-8' }, badge(q.severity, q.text))));
    return card(h('span', null, c.name, ' ', h('span', { class: 'pill' }, c.display || p.type)), body, { span: 4 });
  }

  function profileTab(el) {
    let q = ''; let shown = 24;
    const search = h('input', { class: 'input search', type: 'search', placeholder: 'Filter columns…', oninput: (e) => { q = e.target.value.toLowerCase(); shown = 24; draw(); } });
    el.appendChild(h('div', { class: 'row mt-16' }, search));
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    const more = h('div', { class: 'mt-16', style: { textAlign: 'center' } }); el.appendChild(more);
    function draw() {
      clear(grid); clear(more);
      const list = D.profiles.map((p, i) => [p, i]).filter(([p]) => !q || p.name.toLowerCase().includes(q));
      list.slice(0, shown).forEach(([p, i]) => grid.appendChild(profileCard(p, i)));
      if (list.length > shown) more.appendChild(btn(`Show ${Math.min(24, list.length - shown)} more of ${list.length - shown}`, () => { shown += 24; draw(); }));
    }
    draw();
  }

  function schemaTab(el) {
    const rows = D.columns.map((c, i) => ({ ...c, type: D.profiles[i].type, nullPct: D.profiles[i].nullPct, distinct: D.profiles[i].distinct, unique: D.profiles[i].unique }));
    el.appendChild(h('div', { class: 'card mt-16' }, h('div', { class: 'card-body flush' }, table(rows, [
      { key: 'name', label: 'Column', render: (r) => h('span', { class: 'mono', style: { fontWeight: 600 } }, r.name) },
      { key: 'display', label: 'Type', render: (r) => h('span', { class: 'pill' }, r.display || r.type) },
      { key: 'physical', label: 'Physical', fmt: (v) => v || '–' },
      { key: 'nullable', label: 'Nullable', render: (r) => (r.nullable ? 'yes' : badge('good', 'required')) },
      { key: 'nullPct', label: 'Missing', num: true, fmt: (v) => fmt.pct(v), bar: { max: 1, color: 'var(--warning)' } },
      { key: 'distinct', label: 'Distinct', num: true, fmt: fmt.num },
      { key: 'unique', label: 'Key?', render: (r) => (r.unique ? badge('info', 'candidate key') : '') },
      { key: 'spark', label: 'Spark type', render: (r) => h('code', null, r.spark || '–') }
    ], { pageSize: 500, maxHeight: 640, sort: null }))));
  }

  function qualityTab(el) {
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    const findings = [];
    D.profiles.forEach((p) => p.quality.forEach((q) => findings.push({ severity: q.severity, title: `${p.name}: ${q.text}`, detail: `${p.type} · ${fmt.num(p.distinct)} distinct · ${fmt.pct(p.nullPct)} missing` })));
    const dupes = countDuplicates();
    if (dupes) findings.push({ severity: 'warning', title: `${dupes} duplicate row(s)`, detail: 'Exact duplicates across all columns in the loaded rows.', fix: 'Use dropDuplicates() or check upstream idempotency.' });
    D.profiles.filter((p) => p.unique && p.type !== 'double').slice(0, 3).forEach((p) => findings.push({ severity: 'good', title: `${p.name} is unique`, detail: 'Candidate primary key / join key.' }));
    grid.appendChild(card('Findings', UI.findingsList(findings, { emptyTitle: 'No data quality flags', emptyText: 'No missing-value, constant, whitespace or case issues detected.' }), { span: 7 }));
    const comp = D.profiles.map((p) => ({ label: p.name, value: 1 - p.nullPct, color: p.nullPct > 0.5 ? 'var(--warning)' : 'var(--s3)' })).sort((a, b) => a.value - b.value).slice(0, 25);
    grid.appendChild(card('Completeness by column (lowest first)', Charts.hbars(comp, { max: 1, fmt: (v) => fmt.pct(v, 0), valueLabel: 'Non-null', labelWidth: '45%' }), { span: 5 }));
  }

  function parquetTab(el) {
    const P = D.parquet;
    const comp = P.columns.reduce((a, c) => a + c.compressed, 0); const unc = P.columns.reduce((a, c) => a + c.uncompressed, 0);
    el.appendChild(kpis([
      { label: 'Format version', value: String(P.version), foot: P.createdBy || 'unknown writer' },
      { label: 'Row groups', value: fmt.num(P.rowGroups.length), foot: `avg ${fmt.compact(P.numRows / Math.max(1, P.rowGroups.length))} rows · ${fmt.bytes(comp / Math.max(1, P.rowGroups.length))}` },
      { label: 'Compression ratio', value: (comp ? unc / comp : 1).toFixed(2) + '×', foot: `${fmt.bytes(unc)} → ${fmt.bytes(comp)}` },
      { label: 'Codecs', value: [...new Set(P.columns.map((c) => c.codec))].join(', '), foot: [...new Set(P.columns.flatMap((c) => c.encodings))].slice(0, 3).join(', ') }
    ]));
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    const smallGroups = P.rowGroups.filter((g) => g.compressed < 16 * 1024 * 1024).length;
    const notes = [];
    if (P.rowGroups.length > 1 && smallGroups === P.rowGroups.length) notes.push({ severity: 'info', title: 'Small row groups', detail: `All ${P.rowGroups.length} row groups are under 16 MB. Spark/Athena work best with 64–512 MB row groups.`, fix: 'Write larger files (coalesce before write) or raise parquet.block.size.' });
    if (P.fileSize < 32 * 1024 * 1024) notes.push({ severity: 'info', title: 'Small file', detail: `${fmt.bytes(P.fileSize)}. Many small files slow down S3 listing and query planning.`, fix: 'Compact into 128 MB–1 GB files.' });
    if (P.columns.some((c) => c.codec === 'UNCOMPRESSED')) notes.push({ severity: 'warning', title: 'Uncompressed columns', detail: 'Columns are stored without compression.', fix: 'Use SNAPPY or ZSTD.' });
    grid.appendChild(card('Row groups', Charts.columns({ categories: P.rowGroups.map((g) => 'RG ' + g.index), series: [{ name: 'Compressed bytes', values: P.rowGroups.map((g) => g.compressed), color: 'var(--s1)' }] }, { fmt: fmt.bytes, height: 200 }), { span: 6 }));
    grid.appendChild(card('Compression ratio by column', Charts.hbars(P.columns.map((c) => ({ label: c.path, value: c.ratio, color: 'var(--s3)', extra: [{ k: 'Compressed', v: fmt.bytes(c.compressed) }] })).sort((a, b) => b.value - a.value), { fmt: (v) => v.toFixed(2) + '×', valueLabel: 'Ratio', labelWidth: '45%' }), { span: 6 }));
    if (notes.length) grid.appendChild(card('Layout advice', UI.findingsList(notes), { span: 12 }));
    grid.appendChild(card('Column chunks', table(P.columns, [
      { key: 'path', label: 'Column', render: (r) => h('span', { class: 'mono' }, r.path) },
      { key: 'type', label: 'Physical' }, { key: 'codec', label: 'Codec' },
      { key: 'encodings', label: 'Encodings', render: (r) => r.encodings.join(', ') },
      { key: 'compressed', label: 'Compressed', num: true, fmt: fmt.bytes, bar: { color: 'var(--s1)' } },
      { key: 'uncompressed', label: 'Raw', num: true, fmt: fmt.bytes },
      { key: 'ratio', label: 'Ratio', num: true, fmt: (v) => v.toFixed(2) + '×' },
      { key: 'nulls', label: 'Nulls (stats)', num: true, fmt: (v) => (v === null ? '–' : fmt.num(v)) },
      { key: 'min', label: 'Min (stats)', fmt: (v) => (v === null || v === undefined ? '–' : String(v).slice(0, 30)) },
      { key: 'max', label: 'Max (stats)', fmt: (v) => (v === null || v === undefined ? '–' : String(v).slice(0, 30)) }
    ], { search: false, pageSize: 500 }), { span: 12, flush: true }));
    if (P.keyValue.length) grid.appendChild(card('Key-value metadata', h('div', { class: 'stack' }, P.keyValue.map((kv) => h('div', null, h('b', { class: 'mono' }, kv.key), h('pre', { class: 'code mt-8', style: { maxHeight: '240px' } }, kv.value)))), { span: 12 }));
  }

  post('ready');
})();
