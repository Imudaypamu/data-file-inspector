'use strict';
/**
 * Webview dashboard helper (extension host side).
 * Creates theme-aware, CSP-locked webview panels that load media/ui.css,
 * media/charts.js and an app script, with a simple typed message bridge.
 */
const vscode = require('vscode');
const crypto = require('crypto');
const path = require('path');

const panels = new Map();

/** When DASHBOARD_RECORD is set (smoke tests), keep the last payload per message type for screenshot replays. */
function record(viewType, type, payload) {
  if (!process.env.DASHBOARD_RECORD) return;
  const store = (globalThis.__dashboardRecord = globalThis.__dashboardRecord || {});
  (store[viewType] = store[viewType] || {})[type] = payload;
}

function nonce() { return crypto.randomBytes(16).toString('base64').replace(/[^a-zA-Z0-9]/g, ''); }
function safeJson(v) { return JSON.stringify(v ?? null).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029'); }

/**
 * @param {vscode.ExtensionContext} context
 * @param {object} opts
 * @param {string} opts.viewType   unique view type id
 * @param {string} opts.title      tab title
 * @param {string} opts.script     app script file inside media/
 * @param {string} [opts.key]      reuse key - same key reveals existing panel
 * @param {object} [opts.initial]  data injected as window.__INITIAL__
 * @param {(msg:any, panel:vscode.WebviewPanel)=>any} [opts.onMessage]
 * @param {vscode.ViewColumn} [opts.column]
 * @param {vscode.Uri[]} [opts.roots] extra localResourceRoots
 * @param {string} [opts.csp] override Content-Security-Policy
 * @param {string[]} [opts.styles] extra css files inside media/
 */
function createPanel(context, opts) {
  const key = opts.viewType + '::' + (opts.key || '');
  const existing = panels.get(key);
  if (existing) {
    existing.reveal(opts.column || existing.viewColumn, opts.preserveFocus);
    return { panel: existing, reused: true, post: (type, payload) => { record(opts.viewType, type, payload); return existing.webview.postMessage({ type, payload }); } };
  }
  const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel(opts.viewType, opts.title, { viewColumn: opts.column || vscode.ViewColumn.Active, preserveFocus: !!opts.preserveFocus }, {
    enableScripts: true,
    retainContextWhenHidden: true,
    enableFindWidget: true,
    localResourceRoots: [mediaRoot].concat(opts.roots || [])
  });
  panels.set(key, panel);
  panel.onDidDispose(() => panels.delete(key), null, context.subscriptions);
  const post = attachPanel(context, panel, opts);
  return { panel, reused: false, post };
}

/**
 * Wire an existing webview panel (e.g. from a custom editor) with the dashboard HTML and message bridge.
 * @returns {(type:string, payload:any)=>Thenable<boolean>} post function
 */
function attachPanel(context, panel, opts) {
  const mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot].concat(opts.roots || []) };
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'icon.png');
  panel.webview.html = renderHtml(panel.webview, context, opts);
  record(opts.viewType, '__initial', opts.initial || {});
  const post = (type, payload) => { record(opts.viewType, type, payload); return panel.webview.postMessage({ type, payload }); };
  const sub = panel.webview.onDidReceiveMessage(async (msg) => {
    if (msg && (msg.type === '__webviewError' || msg.type === '__handled')) {
      // diagnostics channel used by the integration smoke tests (and for console debugging)
      const events = (globalThis.__dashboardEvents = globalThis.__dashboardEvents || []);
      events.push({ viewType: opts.viewType, type: msg.type, payload: msg.payload, at: Date.now() });
      if (msg.type === '__webviewError') console.error(`[${opts.viewType}] webview error:`, msg.payload);
      return;
    }
    try {
      if (msg && msg.type === 'copy') { await vscode.env.clipboard.writeText(String(msg.payload.text || '')); return; }
      if (msg && msg.type === 'openFile') { await openLocation(msg.payload.file, msg.payload.line, msg.payload.column); return; }
      if (msg && msg.type === 'openUrl') { await vscode.env.openExternal(vscode.Uri.parse(msg.payload.url)); return; }
      if (msg && msg.type === 'saveSvg') { await saveText(msg.payload.svg, 'graph.svg', { 'SVG image': ['svg'] }); return; }
      if (msg && msg.type === 'openText') { await openUntitled(msg.payload.content, msg.payload.language); return; }
      if (opts.onMessage) await opts.onMessage(msg, panel, post);
    } catch (err) {
      vscode.window.showErrorMessage(`${opts.title}: ${err && err.message ? err.message : err}`);
      post('error', { message: String(err && err.message ? err.message : err) });
    }
  });
  panel.onDidDispose(() => sub.dispose());
  return post;
}

function renderHtml(webview, context, opts) {
  const n = nonce();
  const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', f));
  const csp = (typeof opts.csp === 'function' ? opts.csp(webview) : opts.csp) || [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: https:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${n}'`
  ].join('; ');
  const styles = ['ui.css'].concat(opts.styles || []).map((f) => `<link rel="stylesheet" href="${media(f)}">`).join('\n');
  const scriptAttr = opts.csp ? '' : ` nonce="${n}"`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${styles}
<title>${escapeHtml(opts.title)}</title>
</head>
<body>
<div id="app" class="app"><div class="boot"><span class="spinner"></span><div class="mt-8">Loading ${escapeHtml(opts.title)}…</div></div></div>
<script${scriptAttr}>window.__INITIAL__ = ${safeJson(opts.initial || {})};</script>
<script${scriptAttr} src="${media('charts.js')}"></script>
<script${scriptAttr} src="${media(opts.script)}"></script>
</body>
</html>`;
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

async function openLocation(file, line, column) {
  if (!file) return;
  const uri = /^[a-z][\w+.-]+:\/\//i.test(file) ? vscode.Uri.parse(file) : vscode.Uri.file(file);
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
  if (typeof line === 'number' && line >= 0) {
    const pos = new vscode.Position(Math.min(line, doc.lineCount - 1), Math.max(0, column || 0));
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

async function openUntitled(content, language) {
  const doc = await vscode.workspace.openTextDocument({ content, language: language || 'plaintext' });
  await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
}

async function saveText(text, defaultName, filters) {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  const target = await vscode.window.showSaveDialog({ defaultUri: folder ? vscode.Uri.joinPath(folder.uri, defaultName) : undefined, filters });
  if (!target) return;
  await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
  vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}`);
}

/** Find workspace files honoring an exclude glob and a max count. */
async function findFiles(include, exclude, max) {
  const defaultExclude = '{**/node_modules/**,**/.git/**,**/.venv/**,**/venv/**,**/__pycache__/**,**/dist/**,**/build/**,**/.tox/**,**/site-packages/**}';
  return vscode.workspace.findFiles(include, exclude || defaultExclude, max || 5000);
}

async function readText(uri) {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString('utf8');
}

function relPath(uri) { return vscode.workspace.asRelativePath(uri, false); }

module.exports = { createPanel, attachPanel, openLocation, openUntitled, saveText, findFiles, readText, relPath, safeJson, panels };
