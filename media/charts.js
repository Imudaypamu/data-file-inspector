/* ==========================================================================
   Dashboard UI helpers - zero-dependency DOM helpers + SVG charts for the webview.
   Exposes window.UI and window.Charts.
   ========================================================================== */
(function () {
  'use strict';
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {}, getState() { return null; }, setState() {} };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const handlers = {};

  window.addEventListener('message', (e) => {
    const msg = e.data || {};
    const list = handlers[msg.type] || [];
    let failed = false;
    list.forEach((fn) => {
      try { fn(msg.payload, msg); } catch (err) {
        failed = true; console.error(err);
        vscode.postMessage({ type: '__webviewError', payload: { message: String(err && err.message || err), stack: String(err && err.stack || ''), during: msg.type } });
      }
    });
    if (list.length && !failed) vscode.postMessage({ type: '__handled', payload: { type: msg.type } });
  });
  window.addEventListener('error', (e) => vscode.postMessage({ type: '__webviewError', payload: { message: String(e.message), stack: e.error ? String(e.error.stack) : '', during: 'global' } }));
  window.addEventListener('unhandledrejection', (e) => vscode.postMessage({ type: '__webviewError', payload: { message: String(e.reason && e.reason.message || e.reason), during: 'promise' } }));

  // ---------------------------------------------------------------- DOM
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    appendChildren(el, children);
    return el;
  }
  function appendChildren(el, children) {
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }
  function s(tag, attrs, ...children) {
    const el = document.createElementNS(SVGNS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v);
    }
    for (const c of children.flat(Infinity)) if (c) el.appendChild(c);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function esc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function $(sel, root) { return (root || document).querySelector(sel); }

  // ---------------------------------------------------------------- format
  const fmt = {
    num(n, d) {
      if (n === null || n === undefined || Number.isNaN(n)) return '–';
      if (typeof n !== 'number') return String(n);
      const digits = d !== undefined ? d : (Math.abs(n) < 10 && n % 1 ? 2 : 0);
      return n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: d !== undefined ? d : 0 });
    },
    compact(n) {
      if (n === null || n === undefined || Number.isNaN(n)) return '–';
      const a = Math.abs(n);
      if (a >= 1e12) return (n / 1e12).toFixed(1).replace(/\.0$/, '') + 'T';
      if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
      if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
      if (a >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
      return fmt.num(n);
    },
    bytes(b) {
      if (b === null || b === undefined || Number.isNaN(b)) return '–';
      const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
      let i = 0; let v = Math.abs(b);
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return (b < 0 ? '-' : '') + (i === 0 ? v : v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)) + ' ' + u[i];
    },
    ms(ms) {
      if (ms === null || ms === undefined || Number.isNaN(ms)) return '–';
      if (ms < 1000) return Math.round(ms) + ' ms';
      const sec = ms / 1000;
      if (sec < 60) return sec.toFixed(sec < 10 ? 2 : 1) + ' s';
      const total = Math.round(sec); const m = Math.floor(total / 60); const r = total % 60;
      if (m < 60) return m + 'm ' + r + 's';
      const hh = Math.floor(m / 60); return hh + 'h ' + (m % 60) + 'm';
    },
    pct(p, d = 1) { return (p === null || p === undefined || Number.isNaN(p)) ? '–' : (p * 100).toFixed(d) + '%'; },
    money(n, cur = 'USD') {
      if (n === null || n === undefined || Number.isNaN(n)) return '–';
      return n.toLocaleString(undefined, { style: 'currency', currency: cur, maximumFractionDigits: n < 100 ? 2 : 0 });
    },
    date(t) { if (!t) return '–'; const d = new Date(t); return isNaN(d) ? String(t) : d.toLocaleString(); },
    day(t) { const d = new Date(t); return isNaN(d) ? String(t) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); },
    ago(t) {
      const d = (Date.now() - new Date(t).getTime()) / 1000;
      if (!isFinite(d)) return '–';
      if (d < 60) return 'just now'; if (d < 3600) return Math.floor(d / 60) + 'm ago';
      if (d < 86400) return Math.floor(d / 3600) + 'h ago'; return Math.floor(d / 86400) + 'd ago';
    }
  };

  // ---------------------------------------------------------------- tooltip
  let tipEl = null;
  function tip() {
    if (!tipEl) { tipEl = h('div', { class: 'tooltip', role: 'tooltip' }); document.body.appendChild(tipEl); }
    return tipEl;
  }
  function showTip(evt, content) {
    const t = tip();
    if (typeof content === 'string') t.innerHTML = content; else { clear(t); t.appendChild(content); }
    t.classList.add('show');
    moveTip(evt);
  }
  function moveTip(evt) {
    if (!tipEl) return;
    const pad = 14; const r = tipEl.getBoundingClientRect();
    let x = evt.clientX + pad; let y = evt.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
    tipEl.style.left = Math.max(4, x) + 'px'; tipEl.style.top = Math.max(4, y) + 'px';
  }
  function hideTip() { if (tipEl) tipEl.classList.remove('show'); }
  function tipHtml(title, rows, extra) {
    let out = title ? `<div class="tt-title">${esc(title)}</div>` : '';
    for (const r of rows || []) {
      const dot = r.color ? `<span class="swatch-dot" style="background:${r.color}"></span>` : '';
      out += `<div class="tt-row"><span class="k">${dot}${esc(r.k)}</span><span class="v">${esc(r.v)}</span></div>`;
    }
    if (extra) out += `<pre>${esc(extra)}</pre>`;
    return out;
  }
  function bindTip(el, fn) {
    el.addEventListener('mouseenter', (e) => showTip(e, fn()));
    el.addEventListener('mousemove', moveTip);
    el.addEventListener('mouseleave', hideTip);
  }

  // ---------------------------------------------------------------- components
  const STATUS_ICON = { good: '✓', warning: '!', serious: '▲', critical: '✕', info: 'i' };
  const SEVERITY_ORDER = { critical: 0, serious: 1, warning: 2, info: 3, good: 4 };
  function badge(status, text) {
    const st = STATUS_ICON[status] ? status : 'info';
    return h('span', { class: 'badge ' + st }, h('span', { class: 'ico', 'aria-hidden': 'true' }, STATUS_ICON[st]), text || st);
  }
  function hero({ icon, title, subtitle, actions = [], meta = [] }) {
    return h('header', { class: 'hero' },
      h('div', { class: 'hero-inner' },
        h('div', { class: 'logo', 'aria-hidden': 'true' }, icon || '◆'),
        h('div', null, h('h1', null, title), subtitle ? h('div', { class: 'sub' }, subtitle) : null,
          meta.length ? h('div', { class: 'meta' }, meta.map((m) => h('span', { class: 'pill' }, m))) : null),
        actions.length ? h('div', { class: 'actions' }, actions) : null));
  }
  function btn(label, onClick, opts = {}) {
    return h('button', { class: 'btn ' + (opts.kind || '') + (opts.sm ? ' sm' : ''), title: opts.title, onclick: onClick, disabled: opts.disabled }, label);
  }
  function kpis(items) {
    return h('section', { class: 'kpis' }, items.map((k) => h('div', { class: 'kpi ' + (k.status || ''), title: k.title || '' },
      h('div', { class: 'label' }, k.label),
      h('div', { class: 'value num' }, k.value),
      k.foot ? h('div', { class: 'foot' }, k.foot) : null)));
  }
  function card(title, body, opts = {}) {
    const tools = opts.tools ? h('div', { class: 'tools' }, opts.tools) : null;
    return h('section', { class: 'card ' + (opts.span ? 'span-' + opts.span : '') + (opts.class ? ' ' + opts.class : ''), id: opts.id },
      title ? h('div', { class: 'card-head' }, h('h3', null, title), opts.hint ? h('span', { class: 'hint' }, opts.hint) : null, tools) : null,
      h('div', { class: 'card-body' + (opts.flush ? ' flush' : '') }, body));
  }
  function empty(icon, title, text, action) {
    return h('div', { class: 'empty' }, h('div', { class: 'big' }, icon), h('h3', null, title), h('div', null, text), action ? h('div', { class: 'mt-16' }, action) : null);
  }
  function toast(msg) {
    let t = $('.toast');
    if (!t) { t = h('div', { class: 'toast', role: 'status' }); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200);
  }
  function copy(text) {
    navigator.clipboard.writeText(text).then(() => toast('Copied to clipboard'), () => post('copy', { text }));
  }

  /** Tabs: [{id,label,count,render:(el)=>void}] */
  function tabs(container, items, opts = {}) {
    const bar = h('nav', { class: 'tabs', role: 'tablist' });
    const body = h('div', { class: 'tab-body' });
    let active = opts.active || (vscode.getState() || {})['tab:' + (opts.key || '')] || items[0].id;
    if (!items.find((t) => t.id === active)) active = items[0].id;
    function select(id) {
      active = id;
      if (opts.key) { const st = vscode.getState() || {}; st['tab:' + opts.key] = id; vscode.setState(st); }
      [...bar.children].forEach((b) => { const on = b.dataset.id === id; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
      clear(body); hideTip();
      const t = items.find((x) => x.id === id); if (t) t.render(body);
      if (opts.onChange) opts.onChange(id);
    }
    items.forEach((t) => bar.appendChild(h('button', { class: 'tab', role: 'tab', dataset: { id: t.id }, onclick: () => select(t.id) },
      t.label, t.count !== undefined ? h('span', { class: 'count' }, fmt.compact(t.count)) : null)));
    container.appendChild(bar); container.appendChild(body);
    select(active);
    return { select, get active() { return active; } };
  }

  function segmented(options, value, onChange) {
    const el = h('div', { class: 'segmented', role: 'group' });
    options.forEach((o) => {
      const b = h('button', { class: o.value === value ? 'active' : '', onclick: () => {
        [...el.children].forEach((c) => c.classList.remove('active')); b.classList.add('active'); onChange(o.value);
      } }, o.label);
      el.appendChild(b);
    });
    return el;
  }

  /**
   * Sortable, searchable, paginated table.
   * columns: [{key,label,num,fmt:(v,row)=>string, render:(row)=>Node, width, bar:{max}, sortValue:(row)=>any}]
   */
  function table(rows, columns, opts = {}) {
    const wrap = h('div', { class: 'table-container' });
    const pageSize = opts.pageSize || 100;
    let sortKey = opts.sort ? opts.sort.key : null; let sortDir = opts.sort ? (opts.sort.dir || 'desc') : 'desc';
    let query = ''; let page = 0;
    const tools = h('div', { class: 'table-tools' });
    const search = opts.search === false ? null : h('input', { class: 'input search', placeholder: opts.placeholder || 'Filter rows…', type: 'search', oninput: (e) => { query = e.target.value.toLowerCase(); page = 0; render(); } });
    if (search) tools.appendChild(search);
    if (opts.tools) appendChildren(tools, [opts.tools]);
    const countEl = h('span', { class: 'subtle', style: { marginLeft: 'auto' } });
    tools.appendChild(countEl);
    if (search || opts.tools) wrap.appendChild(tools);
    const tw = h('div', { class: 'table-wrap', style: opts.maxHeight ? { '--table-max': opts.maxHeight + 'px' } : null });
    const tbl = h('table', { class: 'data' });
    const thead = h('thead'); const tbody = h('tbody');
    tbl.append(thead, tbody); tw.appendChild(tbl); wrap.appendChild(tw);
    const foot = h('div', { class: 'table-foot' }); wrap.appendChild(foot);
    const maxes = {};
    columns.forEach((c) => { if (c.bar) maxes[c.key] = c.bar.max || Math.max(1, ...rows.map((r) => +r[c.key] || 0)); });

    function val(row, c) { return c.sortValue ? c.sortValue(row) : row[c.key]; }
    function renderHead() {
      clear(thead);
      const tr = h('tr');
      columns.forEach((c) => {
        const sortable = c.sortable !== false;
        const th = h('th', { class: (c.num ? 'n ' : '') + (sortable ? 'sortable' : ''), style: c.width ? { width: c.width } : null,
          onclick: sortable ? () => { if (sortKey === c.key) sortDir = sortDir === 'asc' ? 'desc' : 'asc'; else { sortKey = c.key; sortDir = c.num ? 'desc' : 'asc'; } render(); } : null },
        c.label, sortKey === c.key ? h('span', { class: 'arrow' }, sortDir === 'asc' ? '▲' : '▼') : null);
        tr.appendChild(th);
      });
      thead.appendChild(tr);
    }
    function render() {
      renderHead();
      let data = rows;
      if (query) data = data.filter((r) => columns.some((c) => String(c.fmt ? c.fmt(r[c.key], r) : (r[c.key] ?? '')).toLowerCase().includes(query)) || (opts.searchText && opts.searchText(r).toLowerCase().includes(query)));
      if (sortKey) {
        const c = columns.find((x) => x.key === sortKey);
        data = [...data].sort((a, b) => {
          const va = val(a, c); const vb = val(b, c);
          let r = (typeof va === 'number' && typeof vb === 'number') ? va - vb : String(va ?? '').localeCompare(String(vb ?? ''), undefined, { numeric: true });
          return sortDir === 'asc' ? r : -r;
        });
      }
      const pages = Math.max(1, Math.ceil(data.length / pageSize));
      if (page >= pages) page = pages - 1;
      clear(tbody);
      const slice = data.slice(page * pageSize, (page + 1) * pageSize);
      if (!slice.length) tbody.appendChild(h('tr', null, h('td', { colspan: columns.length, class: 'muted', style: { textAlign: 'center', padding: '24px' } }, opts.emptyText || 'No rows')));
      slice.forEach((r) => {
        const tr = h('tr', { class: opts.onRowClick ? 'clickable' : '', onclick: opts.onRowClick ? () => { [...tbody.children].forEach((x) => x.classList.remove('selected')); tr.classList.add('selected'); opts.onRowClick(r); } : null });
        columns.forEach((c) => {
          let content;
          if (c.render) content = c.render(r);
          else {
            const v = r[c.key];
            content = c.fmt ? c.fmt(v, r) : (v === null || v === undefined ? '–' : String(v));
          }
          const td = h('td', { class: c.num ? 'n' : '', title: c.title ? c.title(r) : null }, content);
          if (c.bar) {
            const p = Math.max(0, Math.min(1, (+r[c.key] || 0) / maxes[c.key]));
            td.appendChild(h('span', { class: 'cell-bar' }, h('i', { style: { width: (p * 100).toFixed(1) + '%', background: c.bar.color || 'var(--s1)' } })));
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      countEl.textContent = data.length === rows.length ? fmt.num(rows.length) + ' rows' : fmt.num(data.length) + ' of ' + fmt.num(rows.length) + ' rows';
      clear(foot);
      if (pages > 1) {
        foot.append(btn('‹ Prev', () => { page = Math.max(0, page - 1); render(); }, { sm: true, disabled: page === 0 }),
          h('span', null, `Page ${page + 1} of ${pages}`),
          btn('Next ›', () => { page = Math.min(pages - 1, page + 1); render(); }, { sm: true, disabled: page >= pages - 1 }));
      } else foot.classList.add('hidden');
    }
    render();
    wrap.refresh = (newRows) => { rows = newRows; render(); };
    return wrap;
  }

  function findingsList(findings, opts = {}) {
    const list = h('div', { class: 'list' });
    const sorted = [...findings].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
    if (!sorted.length) return empty('✓', opts.emptyTitle || 'No issues found', opts.emptyText || 'Everything looks good.');
    sorted.slice(0, opts.limit || 500).forEach((f) => {
      list.appendChild(h('div', { class: 'list-item finding' + (opts.onClick ? ' clickable' : ''), onclick: opts.onClick ? () => opts.onClick(f) : null },
        badge(f.severity, f.severityLabel || f.severity),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { class: 'title' }, f.title, f.code ? h('span', { class: 'subtle mono', style: { marginLeft: '8px', fontWeight: 400 } }, f.code) : null),
          f.detail ? h('div', { class: 'desc' }, f.detail) : null,
          f.location ? h('div', { class: 'desc mono' }, f.location) : null,
          f.fix ? h('div', { class: 'fix' }, h('b', null, 'Fix: '), f.fix) : null)));
    });
    return list;
  }

  // ---------------------------------------------------------------- state & messaging
  function post(type, payload) { vscode.postMessage({ type, payload }); }
  function on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); }
  function getState(key, def) { const st = vscode.getState() || {}; return key in st ? st[key] : def; }
  function setState(key, value) { const st = vscode.getState() || {}; st[key] = value; vscode.setState(st); }

  // ================================================================ CHARTS
  const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];
  const STATUS_COLOR = { good: 'var(--good)', warning: 'var(--warning)', serious: 'var(--serious)', critical: 'var(--critical)', info: 'var(--info)' };
  function seriesColor(i) { return SERIES[i % SERIES.length]; }

  function niceTicks(min, max, count = 5) {
    if (min === max) { max = min + 1; }
    const span = max - min; const step0 = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const norm = step0 / mag;
    const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
    const lo = Math.floor(min / step) * step; const hi = Math.ceil(max / step) * step;
    const ticks = []; for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
    return ticks;
  }
  function widthOf(el, def) { const w = el.clientWidth || el.getBoundingClientRect().width; return w > 0 ? w : def; }
  function onResize(el, fn) {
    let last = 0;
    const ro = new ResizeObserver(() => { const w = el.clientWidth; if (Math.abs(w - last) > 4) { last = w; fn(); } });
    ro.observe(el);
  }

  /** Horizontal bars (HTML). data: [{label,value,color,status,title,onClick}] */
  function hbars(data, opts = {}) {
    const wrap = h('div', { class: 'hbars', style: opts.labelWidth ? { '--label-w': opts.labelWidth } : null });
    const max = opts.max || Math.max(1e-9, ...data.map((d) => d.value));
    const f = opts.fmt || fmt.compact;
    if (!data.length) return empty('∅', 'No data', opts.emptyText || '');
    data.slice(0, opts.limit || 50).forEach((d, i) => {
      const color = d.color || (d.status ? STATUS_COLOR[d.status] : opts.color || 'var(--s1)');
      const row = h('div', { class: 'hbar' + (opts.onClick ? ' clickable' : ''), onclick: opts.onClick ? () => opts.onClick(d, i) : null },
        h('span', { class: 'lbl', title: d.label }, d.label),
        h('span', { class: 'track' }, h('span', { class: 'fill mark', style: { width: Math.max(0.4, (d.value / max) * 100) + '%', background: color } })),
        h('span', { class: 'val' }, f(d.value)));
      bindTip(row, () => tipHtml(d.label, [{ k: opts.valueLabel || 'Value', v: f(d.value), color }].concat(d.extra || []), d.title));
      wrap.appendChild(row);
    });
    return wrap;
  }

  /** Vertical (optionally stacked) columns. data: {categories:[], series:[{name,values,color}]} */
  function columns(data, opts = {}) {
    const el = h('div', { class: 'chart' });
    const legend = data.series.length > 1 ? legendEl(data.series.map((sr, i) => ({ label: sr.name, color: sr.color || seriesColor(i) }))) : null;
    if (legend) el.appendChild(legend);
    const holder = h('div'); el.appendChild(holder);
    const f = opts.fmt || fmt.compact;
    function draw() {
      clear(holder);
      const W = widthOf(el, 600); const H = opts.height || 240;
      const m = { l: 48, r: 10, t: 10, b: opts.rotate ? 64 : 28 };
      const n = data.categories.length;
      if (!n) { holder.appendChild(empty('∅', 'No data', '')); return; }
      const stacked = opts.stacked !== false;
      const totals = data.categories.map((_, i) => stacked ? data.series.reduce((a, sr) => a + (+sr.values[i] || 0), 0) : Math.max(...data.series.map((sr) => +sr.values[i] || 0)));
      const ticks = niceTicks(0, Math.max(1e-9, ...totals), 4); const ymax = ticks[ticks.length - 1];
      const iw = W - m.l - m.r; const ih = H - m.t - m.b;
      const bw = iw / n; const gap = Math.min(12, bw * 0.28); const barW = Math.max(1, bw - gap);
      const y = (v) => m.t + ih - (v / ymax) * ih;
      const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.ariaLabel || 'Column chart' });
      ticks.forEach((t) => { svg.appendChild(s('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) })); svg.appendChild(s('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end', text: f(t) })); });
      const every = Math.max(1, Math.ceil(n / Math.floor(iw / (opts.rotate ? 18 : 56))));
      data.categories.forEach((cat, i) => {
        const x = m.l + i * bw + gap / 2;
        let acc = 0;
        data.series.forEach((sr, si) => {
          const v = +sr.values[i] || 0; if (v <= 0) return;
          const y0 = stacked ? y(acc) : y(0); const y1 = stacked ? y(acc + v) : y(v);
          const hgt = Math.max(0.5, y0 - y1 - (stacked && si > 0 ? 2 : 0));
          const isTop = !stacked || data.series.slice(si + 1).every((o) => !(+o.values[i] > 0));
          const r = isTop ? Math.min(4, barW / 2, hgt) : 0;
          svg.appendChild(s('path', { class: 'mark', d: roundedTop(x, y0 - hgt, barW, hgt, r), style: { fill: sr.color || seriesColor(si) } }));
          acc += v;
        });
        const hit = s('rect', { class: 'hit', x: m.l + i * bw, y: m.t, width: bw, height: ih });
        bindTip(hit, () => tipHtml(cat, data.series.map((sr, si) => ({ k: sr.name, v: f(+sr.values[i] || 0), color: sr.color || seriesColor(si) })).concat(data.series.length > 1 && stacked ? [{ k: 'Total', v: f(totals[i]) }] : [])));
        if (opts.onClick) hit.addEventListener('click', () => opts.onClick(cat, i));
        svg.appendChild(hit);
        if (i % every === 0) {
          const lbl = opts.xfmt ? opts.xfmt(cat, i) : String(cat);
          const tx = m.l + i * bw + bw / 2;
          svg.appendChild(opts.rotate
            ? s('text', { x: tx, y: m.t + ih + 10, 'text-anchor': 'end', transform: `rotate(-40 ${tx} ${m.t + ih + 10})`, text: truncate(lbl, 14) })
            : s('text', { x: tx, y: H - 8, 'text-anchor': 'middle', text: truncate(lbl, 12) }));
        }
      });
      svg.appendChild(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: y(0), y2: y(0) }));
      holder.appendChild(svg);
    }
    requestAnimationFrame(draw); onResize(el, draw);
    return el;
  }
  function roundedTop(x, y, w, hgt, r) {
    if (r <= 0) return `M${x},${y}h${w}v${hgt}h${-w}z`;
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  }
  function truncate(t, n) { t = String(t); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function legendEl(items, onToggle) {
    const lg = h('div', { class: 'legend' + (onToggle ? ' clickable' : '') });
    items.forEach((it, i) => {
      const item = h('span', { class: 'item', onclick: onToggle ? () => { item.classList.toggle('off'); onToggle(i, !item.classList.contains('off')); } : null },
        h('span', { class: 'swatch-dot', style: { background: it.color } }), it.label);
      lg.appendChild(item);
    });
    return lg;
  }

  /** Line / area chart with crosshair. data: {x:[...], series:[{name, values, color}]} */
  function line(data, opts = {}) {
    const el = h('div', { class: 'chart' });
    const visible = data.series.map(() => true);
    if (data.series.length > 1) el.appendChild(legendEl(data.series.map((sr, i) => ({ label: sr.name, color: sr.color || seriesColor(i) })), (i, on) => { visible[i] = on; draw(); }));
    const holder = h('div'); el.appendChild(holder);
    const f = opts.fmt || fmt.compact; const xf = opts.xfmt || ((v) => String(v));
    function draw() {
      clear(holder);
      const W = widthOf(el, 600); const H = opts.height || 220;
      const m = { l: 48, r: 14, t: 10, b: 26 };
      const n = data.x.length;
      if (!n) { holder.appendChild(empty('∅', 'No data', '')); return; }
      const vals = data.series.filter((_, i) => visible[i]).flatMap((sr) => sr.values.filter((v) => v !== null && v !== undefined));
      const minV = opts.zero === false ? Math.min(...vals) : Math.min(0, ...vals);
      const ticks = niceTicks(minV, Math.max(minV + 1e-9, ...vals), 4);
      const ymin = ticks[0]; const ymax = ticks[ticks.length - 1];
      const iw = W - m.l - m.r; const ih = H - m.t - m.b;
      const x = (i) => m.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
      const y = (v) => m.t + ih - ((v - ymin) / (ymax - ymin)) * ih;
      const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.ariaLabel || 'Line chart' });
      ticks.forEach((t) => { svg.appendChild(s('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) })); svg.appendChild(s('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end', text: f(t) })); });
      const every = Math.max(1, Math.ceil(n / Math.floor(iw / 70)));
      data.x.forEach((xv, i) => { if (i % every === 0) svg.appendChild(s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', text: truncate(xf(xv, i), 12) })); });
      data.series.forEach((sr, si) => {
        if (!visible[si]) return;
        const color = sr.color || seriesColor(si);
        let d = ''; let started = false;
        sr.values.forEach((v, i) => { if (v === null || v === undefined) { started = false; return; } d += (started ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1); started = true; });
        if (opts.area && data.series.length === 1) {
          const gid = 'g' + Math.random().toString(36).slice(2);
          svg.appendChild(s('defs', null, s('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: '0%', style: { stopColor: color, stopOpacity: 0.28 } }), s('stop', { offset: '100%', style: { stopColor: color, stopOpacity: 0.02 } }))));
          svg.appendChild(s('path', { d: d + `L${x(n - 1)},${y(Math.max(0, ymin))}L${x(0)},${y(Math.max(0, ymin))}Z`, style: { fill: `url(#${gid})` } }));
        }
        svg.appendChild(s('path', { class: 'mark', d, style: { fill: 'none', stroke: color, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' } }));
        if (n <= 40) sr.values.forEach((v, i) => { if (v !== null && v !== undefined) svg.appendChild(s('circle', { cx: x(i), cy: y(v), r: 2.5, style: { fill: color } })); });
      });
      svg.appendChild(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: y(Math.max(ymin, 0)), y2: y(Math.max(ymin, 0)) }));
      const cross = s('line', { class: 'crosshair', y1: m.t, y2: m.t + ih, style: { display: 'none' } });
      const dots = s('g'); svg.appendChild(cross); svg.appendChild(dots);
      const overlay = s('rect', { x: m.l, y: m.t, width: iw, height: ih, style: { fill: 'transparent' } });
      overlay.addEventListener('mousemove', (e) => {
        const r = svg.getBoundingClientRect(); const px = (e.clientX - r.left) * (W / r.width);
        const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
        cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.style.display = '';
        clear(dots);
        const rows = [];
        data.series.forEach((sr, si) => { if (!visible[si]) return; const v = sr.values[i]; if (v === null || v === undefined) return;
          const color = sr.color || seriesColor(si);
          dots.appendChild(s('circle', { cx: x(i), cy: y(v), r: 4.5, style: { fill: color, stroke: 'var(--surface)', strokeWidth: 2 } }));
          rows.push({ k: sr.name, v: f(v), color }); });
        showTip(e, tipHtml(xf(data.x[i], i, true), rows));
      });
      overlay.addEventListener('mouseleave', () => { cross.style.display = 'none'; clear(dots); hideTip(); });
      if (opts.onClick) overlay.addEventListener('click', (e) => { const r = svg.getBoundingClientRect(); const px = (e.clientX - r.left) * (W / r.width); opts.onClick(Math.round(((px - m.l) / iw) * (n - 1))); });
      svg.appendChild(overlay);
      holder.appendChild(svg);
    }
    requestAnimationFrame(draw); onResize(el, draw);
    return el;
  }

  /** Donut with legend. data: [{label,value,color}] - folds beyond 7 into "Other". */
  function donut(data, opts = {}) {
    const f = opts.fmt || fmt.compact;
    let items = [...data].filter((d) => d.value > 0);
    if (opts.sort !== false) items.sort((a, b) => b.value - a.value);
    if (items.length > 8) { const rest = items.slice(7); items = items.slice(0, 7).concat([{ label: 'Other', value: rest.reduce((a, d) => a + d.value, 0), color: 'var(--ink-3)' }]); }
    const total = items.reduce((a, d) => a + d.value, 0);
    const wrap = h('div', { class: 'chart', style: { display: 'flex', gap: '18px', alignItems: 'center', flexWrap: 'wrap' } });
    if (!total) return empty('∅', 'No data', '');
    const size = opts.size || 150; const r = size / 2 - 4; const ir = r * 0.62; const c = size / 2;
    const svg = s('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, style: { width: size + 'px', flex: 'none' }, role: 'img', 'aria-label': opts.ariaLabel || 'Donut chart' });
    let a0 = -Math.PI / 2;
    items.forEach((d, i) => {
      const color = d.color || (d.status ? STATUS_COLOR[d.status] : seriesColor(i));
      const frac = d.value / total; const a1 = a0 + frac * Math.PI * 2;
      const path = frac >= 0.9999
        ? `M${c},${c - r}A${r},${r} 0 1 1 ${c - 0.01},${c - r}L${c - 0.01},${c - ir}A${ir},${ir} 0 1 0 ${c},${c - ir}Z`
        : arcPath(c, r, ir, a0, a1);
      const p = s('path', { class: 'mark', d: path, style: { fill: color, stroke: 'var(--surface)', strokeWidth: 2 } });
      bindTip(p, () => tipHtml(d.label, [{ k: opts.valueLabel || 'Value', v: f(d.value), color }, { k: 'Share', v: fmt.pct(frac) }]));
      if (opts.onClick) { p.style.cursor = 'pointer'; p.addEventListener('click', () => opts.onClick(d)); }
      svg.appendChild(p); a0 = a1;
    });
    svg.appendChild(s('text', { x: c, y: c - 2, 'text-anchor': 'middle', style: { fontSize: '18px', fontWeight: 700, fill: 'var(--ink)' }, text: opts.center !== undefined ? opts.center : f(total) }));
    svg.appendChild(s('text', { x: c, y: c + 14, 'text-anchor': 'middle', style: { fontSize: '10.5px', fill: 'var(--ink-3)' }, text: opts.centerLabel || 'total' }));
    wrap.appendChild(svg);
    const lg = h('div', { class: 'stack', style: { gap: '6px', flex: 1, minWidth: '140px' } });
    items.forEach((d, i) => {
      const color = d.color || (d.status ? STATUS_COLOR[d.status] : seriesColor(i));
      lg.appendChild(h('div', { class: 'row', style: { gap: '8px', fontSize: '12.5px', cursor: opts.onClick ? 'pointer' : '' }, onclick: opts.onClick ? () => opts.onClick(d) : null },
        h('span', { class: 'swatch-dot', style: { background: color } }), h('span', { class: 'ellipsis', style: { flex: 1 } }, d.label),
        h('span', { class: 'muted num' }, f(d.value)), h('span', { class: 'subtle num', style: { width: '46px', textAlign: 'right' } }, fmt.pct(d.value / total, 0))));
    });
    wrap.appendChild(lg);
    return wrap;
  }
  function arcPath(c, r, ir, a0, a1) {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, a) => `${(c + rad * Math.cos(a)).toFixed(2)},${(c + rad * Math.sin(a)).toFixed(2)}`;
    return `M${p(r, a0)}A${r},${r} 0 ${large} 1 ${p(r, a1)}L${p(ir, a1)}A${ir},${ir} 0 ${large} 0 ${p(ir, a0)}Z`;
  }

  /** Score gauge 0..100 with status coloring. */
  function gauge(score, opts = {}) {
    const st = score >= 90 ? 'good' : score >= 70 ? 'warning' : score >= 50 ? 'serious' : 'critical';
    const label = opts.label || ({ good: 'Excellent', warning: 'Needs attention', serious: 'Poor', critical: 'Critical' })[st];
    const R = 54; const C = 2 * Math.PI * R; const frac = Math.max(0, Math.min(100, score)) / 100;
    const svg = s('svg', { viewBox: '0 0 132 132', role: 'img', 'aria-label': `Score ${Math.round(score)} of 100` },
      s('circle', { class: 'gtrack', cx: 66, cy: 66, r: R, style: { fill: 'none', strokeWidth: 12 } }),
      s('circle', { cx: 66, cy: 66, r: R, transform: 'rotate(-90 66 66)', style: { fill: 'none', stroke: STATUS_COLOR[st], strokeWidth: 12, strokeLinecap: 'round', strokeDasharray: `${C * frac} ${C}` } }),
      s('text', { class: 'score', x: 66, y: 72, 'text-anchor': 'middle', text: String(Math.round(score)) }),
      s('text', { class: 'of', x: 66, y: 90, 'text-anchor': 'middle', text: 'of 100' }));
    return h('div', { class: 'gauge' }, svg, h('div', null, badge(st, label), opts.caption ? h('div', { class: 'muted mt-8', style: { fontSize: '12.5px' } }, opts.caption) : null, opts.extra || null));
  }

  /** Heatmap. data: {rows:[], cols:[], values:[[...]]} sequential blue. */
  function heatmap(data, opts = {}) {
    const el = h('div', { class: 'chart' });
    const f = opts.fmt || fmt.compact;
    const ramp = ['var(--surface-2)', 'var(--q1)', 'var(--q2)', 'var(--q3)', 'var(--q4)', 'var(--q5)', 'var(--q6)', 'var(--q7)'];
    function draw() {
      clear(el);
      const W = widthOf(el, 600);
      const lw = opts.labelWidth || 90; const top = opts.colLabelHeight || 22;
      const cw = Math.max(8, (W - lw) / data.cols.length); const ch = opts.cellHeight || Math.min(28, Math.max(14, cw * 0.8));
      const H = top + ch * data.rows.length + 4;
      const max = Math.max(1e-9, ...data.values.flat().map((v) => +v || 0));
      const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.ariaLabel || 'Heatmap' });
      const everyC = Math.max(1, Math.ceil(data.cols.length / Math.floor((W - lw) / 26)));
      data.cols.forEach((c, j) => { if (j % everyC === 0) svg.appendChild(s('text', { x: lw + j * cw + cw / 2, y: top - 8, 'text-anchor': 'middle', text: truncate(c, 8) })); });
      data.rows.forEach((r, i) => {
        svg.appendChild(s('text', { x: lw - 8, y: top + i * ch + ch / 2 + 4, 'text-anchor': 'end', text: truncate(r, 14) }));
        data.cols.forEach((c, j) => {
          const v = +((data.values[i] || [])[j]) || 0;
          const idx = v <= 0 ? 0 : 1 + Math.min(6, Math.floor((v / max) * 6.999));
          const cell = s('rect', { class: 'heat-cell mark', x: lw + j * cw, y: top + i * ch, width: cw, height: ch, rx: 3, style: { fill: opts.color ? opts.color(v, i, j) : ramp[idx] } });
          bindTip(cell, () => tipHtml(`${r} · ${c}`, [{ k: opts.valueLabel || 'Value', v: f(v) }], opts.detail ? opts.detail(i, j) : null));
          if (opts.onClick) { cell.style.cursor = 'pointer'; cell.addEventListener('click', () => opts.onClick(i, j, v)); }
          svg.appendChild(cell);
          if (opts.showValues && v && cw > 26) svg.appendChild(s('text', { x: lw + j * cw + cw / 2, y: top + i * ch + ch / 2 + 4, 'text-anchor': 'middle', style: { fill: idx >= 4 ? '#fff' : 'var(--ink)', fontSize: '10.5px', pointerEvents: 'none' }, text: opts.cellText ? opts.cellText(v) : f(v) }));
        });
      });
      el.appendChild(svg);
    }
    requestAnimationFrame(draw); onResize(el, draw);
    return el;
  }

  /** Histogram of numeric values. */
  function histogram(values, opts = {}) {
    const vals = values.filter((v) => typeof v === 'number' && isFinite(v));
    if (!vals.length) return empty('∅', 'No numeric values', '');
    let min = Infinity; let max = -Infinity; for (const v of vals) { if (v < min) min = v; if (v > max) max = v; }
    const bins = opts.bins || Math.min(30, Math.max(5, Math.ceil(Math.sqrt(vals.length))));
    const width = (max - min) / bins || 1;
    const counts = new Array(bins).fill(0);
    for (const v of vals) counts[Math.min(bins - 1, Math.floor((v - min) / width))]++;
    const f = opts.fmt || fmt.compact;
    const cats = counts.map((_, i) => `${f(min + i * width)} – ${f(min + (i + 1) * width)}`);
    return columns({ categories: cats, series: [{ name: opts.label || 'Count', values: counts, color: opts.color }] }, { height: opts.height || 200, xfmt: (c) => c.split(' – ')[0] });
  }

  /** Sparkline (inline). */
  function sparkline(values, opts = {}) {
    const W = opts.width || 90; const H = opts.height || 22;
    const vals = values.map((v) => +v || 0); const max = Math.max(1e-9, ...vals); const min = Math.min(0, ...vals);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, style: { width: W + 'px', display: 'inline-block', verticalAlign: 'middle' } });
    if (opts.bars) {
      const bw = W / vals.length;
      vals.forEach((v, i) => { const hh = ((v - min) / (max - min)) * (H - 2); svg.appendChild(s('rect', { x: i * bw + 0.5, y: H - hh, width: Math.max(1, bw - 1), height: Math.max(hh, 0.5), rx: 1, style: { fill: opts.color || 'var(--s1)' } })); });
    } else {
      const d = vals.map((v, i) => (i ? 'L' : 'M') + ((i / Math.max(1, vals.length - 1)) * W).toFixed(1) + ',' + (H - 1 - ((v - min) / (max - min)) * (H - 2)).toFixed(1)).join('');
      svg.appendChild(s('path', { d, style: { fill: 'none', stroke: opts.color || 'var(--s1)', strokeWidth: 1.5 } }));
    }
    return svg;
  }

  /** Gantt timeline. items: [{lane, start, end, label, color, status, detail}] */
  function timeline(items, opts = {}) {
    const el = h('div', { class: 'chart timeline' });
    function draw() {
      clear(el);
      if (!items.length) { el.appendChild(empty('∅', 'No timeline data', '')); return; }
      const lanes = opts.lanes || [...new Set(items.map((i) => i.lane))];
      const W = widthOf(el, 700); const lw = opts.labelWidth || 110; const rowH = opts.rowHeight || 22; const top = 22;
      const H = top + lanes.length * rowH + 6;
      const t0 = opts.start ?? Math.min(...items.map((i) => i.start)); const t1 = opts.end ?? Math.max(...items.map((i) => i.end));
      const span = Math.max(1, t1 - t0);
      const x = (t) => lw + ((t - t0) / span) * (W - lw - 8);
      const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Timeline' });
      niceTicks(0, span, 6).forEach((t) => { if (t > span) return; svg.appendChild(s('line', { class: 'gridline', x1: x(t0 + t), x2: x(t0 + t), y1: top - 4, y2: H })); svg.appendChild(s('text', { x: x(t0 + t), y: 12, 'text-anchor': 'middle', text: opts.tfmt ? opts.tfmt(t) : fmt.ms(t) })); });
      lanes.forEach((ln, i) => svg.appendChild(s('text', { class: 'lane-label', x: lw - 8, y: top + i * rowH + rowH / 2 + 4, 'text-anchor': 'end', text: truncate(ln, 16) })));
      items.forEach((it) => {
        const li = lanes.indexOf(it.lane); if (li < 0) return;
        const bx = x(it.start); const bw = Math.max(2, x(it.end) - bx);
        const color = it.color || (it.status ? STATUS_COLOR[it.status] : 'var(--s1)');
        const r = s('rect', { class: 'bar mark', x: bx, y: top + li * rowH + 3, width: bw, height: rowH - 6, rx: 3, style: { fill: color } });
        bindTip(r, () => tipHtml(it.label || it.lane, [{ k: 'Duration', v: fmt.ms(it.end - it.start) }, { k: 'Start', v: '+' + fmt.ms(it.start - t0) }].concat(it.extra || []), it.detail));
        if (opts.onClick) { r.style.cursor = 'pointer'; r.addEventListener('click', () => opts.onClick(it)); }
        svg.appendChild(r);
      });
      el.appendChild(svg);
    }
    requestAnimationFrame(draw); onResize(el, draw);
    return el;
  }

  /**
   * Layered DAG with pan/zoom.
   * graph: {nodes:[{id,label,sub,color,flag,title}], edges:[{from,to,label}]}
   * opts: {direction:'TB'|'LR', height, onNodeClick(node), nodeWidth}
   */
  function dag(graph, opts = {}) {
    const dir = opts.direction || 'TB';
    const el = h('div', { class: 'dag', style: { '--dag-h': (opts.height || 560) + 'px' } });
    const nodes = graph.nodes.map((n) => ({ ...n }));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges = graph.edges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
    if (!nodes.length) { el.appendChild(empty('∅', opts.emptyTitle || 'Nothing to draw', opts.emptyText || '')); return el; }
    const NW = opts.nodeWidth || 190; const NH = opts.nodeHeight || 46;
    layoutDag(nodes, edges, dir, NW, NH, opts);
    const minX = Math.min(...nodes.map((n) => n.x)) - 40; const minY = Math.min(...nodes.map((n) => n.y)) - 40;
    const maxX = Math.max(...nodes.map((n) => n.x + NW)) + 40; const maxY = Math.max(...nodes.map((n) => n.y + NH)) + 40;
    const svg = s('svg', { role: 'img', 'aria-label': opts.ariaLabel || 'Graph' });
    const defs = s('defs', null, s('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0L10,5L0,10z', style: { fill: 'var(--axis)' } })),
      s('marker', { id: 'arrowhl', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0,0L10,5L0,10z', style: { fill: 'var(--accent)' } })));
    svg.appendChild(defs);
    const g = s('g'); svg.appendChild(g);
    const edgeEls = [];
    edges.forEach((e) => {
      const a = byId.get(e.from); const b = byId.get(e.to);
      let d;
      if (dir === 'LR') {
        const x1 = a.x + NW; const y1 = a.y + NH / 2; const x2 = b.x - 2; const y2 = b.y + NH / 2; const mx = (x1 + x2) / 2;
        d = x2 > x1 ? `M${x1},${y1}C${mx},${y1} ${mx},${y2} ${x2},${y2}` : `M${x1},${y1}C${x1 + 60},${y1} ${x2 - 60},${y2} ${x2},${y2}`;
      } else {
        const x1 = a.x + NW / 2; const y1 = a.y + NH; const x2 = b.x + NW / 2; const y2 = b.y - 2; const my = (y1 + y2) / 2;
        d = y2 > y1 ? `M${x1},${y1}C${x1},${my} ${x2},${my} ${x2},${y2}` : `M${x1},${y1}C${x1},${y1 + 60} ${x2},${y2 - 60} ${x2},${y2}`;
      }
      const p = s('path', { class: 'edge', d, 'marker-end': 'url(#arrow)', style: e.dashed ? { strokeDasharray: '5 4' } : null });
      if (e.color) p.style.stroke = e.color;
      g.appendChild(p); edgeEls.push({ e, p });
      if (e.label) {
        const lx = dir === 'LR' ? (a.x + NW + b.x) / 2 : (a.x + b.x + NW) / 2; const ly = dir === 'LR' ? (a.y + b.y + NH) / 2 - 4 : (a.y + NH + b.y) / 2;
        g.appendChild(s('text', { class: 'edge-label', x: lx, y: ly, 'text-anchor': 'middle', text: truncate(e.label, 24) }));
      }
    });
    const nodeEls = new Map();
    nodes.forEach((n) => {
      const color = n.color || 'var(--s1)';
      const ng = s('g', { class: 'node', transform: `translate(${n.x},${n.y})` });
      ng.appendChild(s('rect', { class: 'box', width: NW, height: NH, rx: 8 }));
      ng.appendChild(s('rect', { class: 'stripe', width: 5, height: NH, rx: 2, style: { fill: color } }));
      ng.appendChild(s('text', { class: 't', x: 14, y: n.sub ? 19 : NH / 2 + 4, text: truncate(n.label, Math.floor((NW - 30) / 7)) }));
      if (n.sub) ng.appendChild(s('text', { class: 's', x: 14, y: 35, text: truncate(n.sub, Math.floor((NW - 24) / 6)) }));
      if (n.flag) {
        const fc = STATUS_COLOR[n.flag] || 'var(--warning)';
        ng.appendChild(s('circle', { cx: NW - 12, cy: 12, r: 7, style: { fill: fc } }));
        ng.appendChild(s('text', { x: NW - 12, y: 15.5, 'text-anchor': 'middle', style: { fill: n.flag === 'warning' ? '#0b0b0b' : '#fff', fontSize: '9px', fontWeight: 800 }, text: STATUS_ICON[n.flag] || '!' }));
      }
      bindTip(ng, () => n.tooltip || tipHtml(n.label, n.rows || (n.sub ? [{ k: 'Type', v: n.sub }] : []), n.title));
      ng.addEventListener('click', (ev) => { ev.stopPropagation(); select(n.id); if (opts.onNodeClick) opts.onNodeClick(n); });
      g.appendChild(ng); nodeEls.set(n.id, ng);
    });
    el.appendChild(svg);

    // pan / zoom via viewBox
    let vb = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    const full = { ...vb };
    function apply() { svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`); }
    function fit() { vb = { ...full }; apply(); }
    apply();
    // Initial view: keep nodes readable. Tall/wide graphs start zoomed at >= minScale from the entry edge;
    // tiny graphs are not blown up beyond maxScale.
    function initialView() {
      const W = el.clientWidth; const H = el.clientHeight;
      if (!W || !H) return;
      const fitScale = Math.min(W / full.w, H / full.h);
      const minScale = opts.minScale || 0.8; const maxScale = opts.maxScale || 1.25;
      let sc = fitScale;
      if (fitScale < minScale) sc = minScale; else if (fitScale > maxScale) sc = maxScale; else { fit(); return; }
      const w = W / sc; const hgt = H / sc;
      const cx = full.x + full.w / 2; const cy = full.y + full.h / 2;
      vb = {
        x: fitScale < minScale && dir === 'LR' ? full.x : cx - w / 2,
        y: fitScale < minScale && dir !== 'LR' ? full.y : cy - hgt / 2,
        w, h: hgt
      };
      apply();
    }
    requestAnimationFrame(initialView);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect(); const k = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      const scale = Math.max(vb.w / r.width, vb.h / r.height);
      const offX = (r.width * scale - vb.w) / 2; const offY = (r.height * scale - vb.h) / 2;
      const px = vb.x - offX + (e.clientX - r.left) * scale; const py = vb.y - offY + (e.clientY - r.top) * scale;
      vb = { x: px - (px - vb.x) * k, y: py - (py - vb.y) * k, w: vb.w * k, h: vb.h * k }; apply();
    }, { passive: false });
    let drag = null;
    el.addEventListener('mousedown', (e) => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY, vb: { ...vb } }; });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return; const r = svg.getBoundingClientRect(); const scale = Math.max(vb.w / r.width, vb.h / r.height);
      vb.x = drag.vb.x - (e.clientX - drag.x) * scale; vb.y = drag.vb.y - (e.clientY - drag.y) * scale; apply();
    });
    window.addEventListener('mouseup', () => { drag = null; });
    el.addEventListener('click', () => select(null));

    function select(id) {
      nodeEls.forEach((ng) => ng.classList.remove('sel', 'dim'));
      edgeEls.forEach(({ p }) => { p.classList.remove('hl', 'dim'); p.setAttribute('marker-end', 'url(#arrow)'); });
      if (!id) return;
      const up = reach(id, 'up'); const down = reach(id, 'down'); const keep = new Set([id, ...up, ...down]);
      nodeEls.forEach((ng, nid) => { if (!keep.has(nid)) ng.classList.add('dim'); });
      nodeEls.get(id)?.classList.add('sel');
      edgeEls.forEach(({ e, p }) => {
        const on = (keep.has(e.from) && keep.has(e.to)) && ((down.has(e.to) || e.to === id) && (down.has(e.from) || e.from === id) || (up.has(e.from) || e.from === id) && (up.has(e.to) || e.to === id));
        if (on) { p.classList.add('hl'); p.setAttribute('marker-end', 'url(#arrowhl)'); } else p.classList.add('dim');
      });
    }
    function reach(id, way) {
      const out = new Set(); const stack = [id];
      while (stack.length) { const cur = stack.pop(); edges.forEach((e) => { const nxt = way === 'down' ? (e.from === cur ? e.to : null) : (e.to === cur ? e.from : null); if (nxt && !out.has(nxt)) { out.add(nxt); stack.push(nxt); } }); }
      return out;
    }
    function focus(id) {
      const n = byId.get(id); if (!n) return;
      vb = { x: n.x + NW / 2 - 450, y: n.y + NH / 2 - 280, w: 900, h: 560 }; apply(); select(id);
    }
    const tools = h('div', { class: 'dag-tools' },
      btn('＋', (e) => { e.stopPropagation(); zoom(1 / 1.25); }, { sm: true, title: 'Zoom in' }),
      btn('－', (e) => { e.stopPropagation(); zoom(1.25); }, { sm: true, title: 'Zoom out' }),
      btn('Fit', (e) => { e.stopPropagation(); fit(); }, { sm: true, title: 'Fit to view' }),
      opts.exportSvg !== false ? btn('SVG', (e) => { e.stopPropagation(); post('saveSvg', { svg: exportSvg() }); }, { sm: true, title: 'Export SVG' }) : null);
    tools.addEventListener('mousedown', (e) => e.stopPropagation());
    el.appendChild(tools);
    function zoom(k) { const cx = vb.x + vb.w / 2; const cy = vb.y + vb.h / 2; vb.w *= k; vb.h *= k; vb.x = cx - vb.w / 2; vb.y = cy - vb.h / 2; apply(); }
    function exportSvg() {
      const clone = svg.cloneNode(true);
      clone.setAttribute('xmlns', SVGNS); clone.setAttribute('viewBox', `${full.x} ${full.y} ${full.w} ${full.h}`);
      clone.setAttribute('width', full.w); clone.setAttribute('height', full.h);
      const cs = getComputedStyle(document.body);
      const resolve = (v) => v.replace(/var\((--[\w-]+)\)/g, (_, name) => cs.getPropertyValue(name).trim() || '#888');
      clone.querySelectorAll('*').forEach((n) => { if (n.getAttribute('style')) n.setAttribute('style', resolve(n.getAttribute('style'))); });
      const style = `<style>.edge{fill:none;stroke:${cs.getPropertyValue('--axis')};stroke-width:1.6}.box{fill:${cs.getPropertyValue('--surface')};stroke:${cs.getPropertyValue('--border')}}text{font-family:Segoe UI,sans-serif}.t{font-size:12px;font-weight:600;fill:${cs.getPropertyValue('--ink')}}.s,.edge-label{font-size:10.5px;fill:${cs.getPropertyValue('--ink-2')}}</style>`;
      return clone.outerHTML.replace(/^<svg([^>]*)>/, `<svg$1>${style}`);
    }
    el.api = { focus, select, fit };
    return el;
  }

  /** Sugiyama-style layered layout: longest-path layering + barycentric ordering. */
  function layoutDag(nodes, edges, dir, NW, NH, opts) {
    const ids = nodes.map((n) => n.id);
    const out = new Map(ids.map((i) => [i, []])); const inn = new Map(ids.map((i) => [i, []]));
    // break cycles via DFS back-edge detection
    const state = new Map(); const back = new Set();
    function dfs(u) { state.set(u, 1); for (const e of edges) if (e.from === u) { const st = state.get(e.to); if (st === 1) back.add(e); else if (!st) dfs(e.to); } state.set(u, 2); }
    ids.forEach((i) => { if (!state.get(i)) dfs(i); });
    edges.forEach((e) => { if (back.has(e)) return; out.get(e.from).push(e.to); inn.get(e.to).push(e.from); });
    const layer = new Map();
    const order = []; const indeg = new Map(ids.map((i) => [i, inn.get(i).length]));
    const q = ids.filter((i) => indeg.get(i) === 0);
    while (q.length) { const u = q.shift(); order.push(u); for (const v of out.get(u)) { indeg.set(v, indeg.get(v) - 1); if (indeg.get(v) === 0) q.push(v); } }
    ids.forEach((i) => { if (!order.includes(i)) order.push(i); });
    order.forEach((u) => { const l = Math.max(-1, ...inn.get(u).map((p) => layer.get(p) ?? -1)) + 1; layer.set(u, l); });
    // pull sources down next to their first consumer for tighter graphs
    [...order].reverse().forEach((u) => { if (!inn.get(u).length && out.get(u).length) layer.set(u, Math.min(...out.get(u).map((v) => layer.get(v))) - 1); });
    const maxL = Math.max(...layer.values());
    const layers = Array.from({ length: maxL + 1 }, () => []);
    order.forEach((u) => layers[Math.max(0, layer.get(u))].push(u));
    const pos = new Map();
    layers.forEach((L) => L.forEach((u, i) => pos.set(u, i)));
    for (let iter = 0; iter < 6; iter++) {
      const range = iter % 2 === 0 ? layers.slice(1) : layers.slice(0, -1).reverse();
      range.forEach((L) => {
        const bc = new Map(L.map((u) => { const nb = iter % 2 === 0 ? inn.get(u) : out.get(u); return [u, nb.length ? nb.reduce((a, p) => a + pos.get(p), 0) / nb.length : pos.get(u)]; }));
        L.sort((a, b) => bc.get(a) - bc.get(b)); L.forEach((u, i) => pos.set(u, i));
      });
    }
    const gapMain = opts.gapMain || (dir === 'LR' ? 80 : 56); const gapCross = opts.gapCross || (dir === 'LR' ? 18 : 26);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const maxCount = Math.max(...layers.map((L) => L.length));
    layers.forEach((L, li) => {
      const crossSize = dir === 'LR' ? NH : NW;
      const offset = ((maxCount - L.length) * (crossSize + gapCross)) / 2;
      L.forEach((u, i) => {
        const n = byId.get(u);
        if (dir === 'LR') { n.x = li * (NW + gapMain); n.y = offset + i * (NH + gapCross); }
        else { n.y = li * (NH + gapMain); n.x = offset + i * (NW + gapCross); }
      });
    });
  }

  window.UI = { vscode, h, s, clear, esc, $, fmt, post, on, getState, setState, badge, hero, btn, kpis, card, empty, toast, copy, tabs, segmented, table, findingsList, showTip, hideTip, moveTip, tipHtml, bindTip, SEVERITY_ORDER, STATUS_ICON };
  window.Charts = { hbars, columns, line, donut, gauge, heatmap, histogram, sparkline, timeline, dag, legend: legendEl, seriesColor, SERIES, STATUS_COLOR, niceTicks };
})();
