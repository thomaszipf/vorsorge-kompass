// Small DOM and formatting helpers. No framework, no innerHTML with data.

/**
 * Create an element. attrs: plain attributes, plus
 *   class, testid (-> data-testid), on<Event> handlers, dataset object, text.
 * children: strings, nodes, arrays, null/false (skipped).
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'testid') el.setAttribute('data-testid', v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// ---------- dates ----------

/** Today in local time as YYYY-MM-DD. */
export function todayIso() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 'YYYY-MM-DD' (or ISO timestamp) -> 'DD.MM.YYYY'. Empty -> '–'. */
export function fmtDate(v) {
  if (!v) return '–';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  if (!m) return String(v);
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/** ISO timestamp -> 'DD.MM.YYYY HH:MM' in local time. */
export function fmtDateTime(v) {
  if (!v) return '–';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- labels ----------

export const KIND_LABEL = {
  mandatory: 'Pflichtvorsorge',
  offer: 'Angebotsvorsorge',
  wish: 'Wunschvorsorge',
};

export const STATUS_LABEL = {
  overdue: 'überfällig',
  due_soon: 'bald fällig',
  ok: 'aktuell',
  offered: 'angeboten',
  done: 'erledigt',
  ended: 'beendet',
  blocked: 'gesperrt',
};

export const ROLE_LABEL = {
  admin: 'Administration',
  hr: 'Personal',
  physician: 'Betriebsarzt/-ärztin',
  auditor: 'Prüfung',
};

export const RESPONSE_LABEL = {
  pending: 'offen',
  accepted: 'angenommen',
  declined: 'abgelehnt',
};

const STATUS_TONE = { overdue: 'red', blocked: 'red', due_soon: 'amber', offered: 'amber', ok: 'green', done: 'green', ended: 'grey' };

/** Which rule set the due date (engine field due_basis; absent before 0.5). */
export const BASIS_LABEL = {
  start: 'Tätigkeitsbeginn',
  rule: 'Regel',
  physician: 'Arzt',
  post_exposure: 'nachgehend',
};

/** Small hint "Grundlage: …" for a due date; null when the API sends no due_basis. */
export function dueBasisHint(o, testid) {
  const label = o && o.due_basis ? BASIS_LABEL[o.due_basis] : null;
  if (!label) return null;
  return h('span', { class: 'sub due-basis', testid, dataset: { basis: o.due_basis }, title: 'Grundlage des Fälligkeitsdatums' }, `Grundlage: ${label}`);
}

export function statusBadge(status, testid) {
  const label = STATUS_LABEL[status] || status || '–';
  return h('span', { class: `badge badge-${STATUS_TONE[status] || 'grey'}`, testid, dataset: { status: status || '' } }, label);
}

export function kindBadge(kind) {
  return h('span', { class: `kind kind-${kind}` }, KIND_LABEL[kind] || kind || '–');
}

export function responseBadge(resp) {
  const tone = resp === 'accepted' ? 'green' : resp === 'declined' ? 'amber' : 'grey';
  return h('span', { class: `badge badge-${tone}` }, RESPONSE_LABEL[resp] || resp || '–');
}

// ---------- toast ----------

export function toast(message, tone = 'error') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = h('div', { class: `toast toast-${tone}`, role: tone === 'error' ? 'alert' : 'status', testid: 'app-toast' },
    h('span', {}, message),
    h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Meldung schließen', onclick: () => t.remove() }, '×'));
  box.appendChild(t);
  setTimeout(() => t.remove(), tone === 'error' ? 8000 : 4000);
}

// ---------- tables ----------

/**
 * Build a table. columns: [{label, cell: (row) => node|string, class?}]
 * opts: {testid, rowTestid: (row)=>string, rowAttrs: (row)=>object, empty: string}
 */
export function table(columns, rows, opts = {}) {
  const tbody = h('tbody');
  if (!rows.length) {
    tbody.appendChild(h('tr', { class: 'empty-row' }, h('td', { colspan: columns.length }, opts.empty || 'Keine Einträge.')));
  }
  for (const row of rows) {
    const extra = opts.rowAttrs ? opts.rowAttrs(row) : {};
    tbody.appendChild(h('tr', { testid: opts.rowTestid ? opts.rowTestid(row) : null, ...extra },
      columns.map((c) => h('td', { class: c.class, 'data-label': c.label }, c.cell(row)))));
  }
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'data', testid: opts.testid },
      opts.caption ? h('caption', { class: 'sr-only' }, opts.caption) : null,
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { scope: 'col', class: c.class === 'col-actions' ? c.class : null }, c.label)))),
      tbody));
}

export function section(title, actions, ...content) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, title), actions && actions.length ? h('div', { class: 'card-actions' }, actions) : null),
    content);
}

export function button(label, attrs = {}) {
  return h('button', { type: 'button', class: 'btn', ...attrs }, label);
}

export function pageHeader(title, subtitle, actions) {
  return h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
    actions && actions.length ? h('div', { class: 'page-actions' }, actions) : null);
}

export function loading() {
  return h('p', { class: 'muted loading', role: 'status' }, 'Wird geladen …');
}

export function errorBox(message, testid) {
  return h('div', { class: 'inline-error', role: 'alert', testid }, message);
}
