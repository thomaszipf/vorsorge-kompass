import { h, table, pageHeader, section, loading, clear, fmtDateTime, button } from './ui.js';
import { api } from './api.js';

export async function renderAudit(container) {
  const verifyBtn = button('Kette prüfen', { class: 'btn btn-primary', testid: 'audit-verify' });
  const result = h('div', { testid: 'audit-verify-result', 'aria-live': 'polite', class: 'verify-result', hidden: true });
  container.append(
    pageHeader('Prüfprotokoll', 'Jede Änderung als Eintrag in einer Hash-Kette. Einträge werden nie geändert oder gelöscht.', [verifyBtn]),
    result);

  verifyBtn.addEventListener('click', async () => {
    verifyBtn.disabled = true;
    result.hidden = false;
    result.className = 'verify-result';
    result.dataset.ok = '';
    clear(result).append(h('span', { role: 'status' }, 'Kette wird geprüft …'));
    try {
      const r = await api.get('/audit/verify');
      const chainOk = r.first_bad_seq == null;
      const dataOk = r.data_ok !== false;
      result.dataset.ok = String(!!r.ok);
      result.dataset.firstBadSeq = r.first_bad_seq ?? '';
      result.dataset.dataOk = String(dataOk);
      result.className = `verify-result ${r.ok ? 'verify-ok' : 'verify-bad'}`;
      container.querySelectorAll('tr.row-blocked').forEach((tr) => tr.classList.remove('row-blocked'));
      if (!chainOk) container.querySelector(`[data-testid="audit-row-${r.first_bad_seq}"]`)?.classList.add('row-blocked');
      clear(result).append(
        chainOk
          ? h('div', {}, h('strong', {}, 'Kette intakt.'), ` ${r.rows} Einträge geprüft, alle Hashes stimmen.`)
          : h('div', {}, h('strong', {}, `Kette gebrochen ab Eintrag Nr. ${r.first_bad_seq}.`),
            ` ${r.rows} Einträge geprüft. Ab diesem Eintrag stimmt der Hash nicht – die Daten wurden außerhalb der Anwendung verändert.`),
        dataOk
          ? h('div', { testid: 'audit-verify-data' }, 'Die Daten stimmen mit dem Prüfprotokoll überein.')
          : mismatchBox(r));
    } catch (err) {
      if (err.status === 401) return;
      result.className = 'verify-result verify-bad';
      clear(result).append(h('span', {}, err.message));
    } finally {
      verifyBtn.disabled = false;
    }
  });

  const entity = h('input', { type: 'search', id: 'audit-filter-entity', testid: 'audit-filter-entity', placeholder: 'ID eines Datensatzes', autocomplete: 'off' });
  const limit = h('select', { id: 'audit-limit', testid: 'audit-limit' },
    ['50', '200', '1000'].map((n) => h('option', { value: n, selected: n === '200' }, n)));
  const listBox = h('div', {}, loading());
  container.append(section('Einträge', null,
    h('form', { class: 'toolbar', onsubmit: (e) => { e.preventDefault(); load(); } },
      h('div', { class: 'field field-inline grow' }, h('label', { for: 'audit-filter-entity' }, 'Datensatz-ID'), entity),
      h('div', { class: 'field field-inline' }, h('label', { for: 'audit-limit' }, 'Anzahl'), limit),
      h('button', { type: 'submit', class: 'btn', testid: 'audit-filter-apply' }, 'Filtern')),
    listBox));

  async function load() {
    clear(listBox).append(loading());
    try {
      const r = await api.get('/audit', { entity_id: entity.value.trim(), limit: limit.value });
      clear(listBox).append(auditTable(r.items || []));
    } catch (err) {
      if (err.status === 401) return;
      clear(listBox).append(h('div', { class: 'inline-error', role: 'alert' }, err.message));
    }
  }
  limit.addEventListener('change', load);
  await load();
}

function auditTable(items) {
  return table([
    { label: 'Nr.', cell: (a) => String(a.seq), class: 'mono' },
    { label: 'Zeitpunkt', cell: (a) => h('span', { class: 'nowrap' }, fmtDateTime(a.at)) },
    { label: 'Benutzer', cell: (a) => a.actor_name || a.actor_username || (a.actor_id ? shortId(a.actor_id) : 'System') },
    { label: 'Aktion', cell: (a) => h('code', {}, a.action) },
    { label: 'Datensatz', cell: (a) => h('span', {}, a.entity, a.entity_id ? h('span', { class: 'sub mono', title: a.entity_id }, shortId(a.entity_id)) : null) },
    { label: 'Inhalt', cell: (a) => a.payload && Object.keys(a.payload).length
      ? h('details', {}, h('summary', {}, 'anzeigen'), h('pre', { class: 'payload' }, JSON.stringify(a.payload, null, 2)))
      : '–' },
    { label: 'Hash', cell: (a) => h('span', { class: 'mono hash', title: a.hash }, String(a.hash || '').slice(0, 12) + '…') },
  ], items, {
    testid: 'audit-table',
    rowTestid: (a) => `audit-row-${a.seq}`,
    rowAttrs: (a) => ({ dataset: { action: a.action || '', entity: a.entity || '' } }),
    empty: 'Keine Einträge.',
    caption: 'Prüfprotokoll',
  });
}

function shortId(id) { return String(id).slice(0, 8); }

const ENTITY_DE = { employee: 'Person', exposure: 'Tätigkeit', offer: 'Angebot', check: 'Vorsorge' };

function mismatchText(m) {
  if (m.reason === 'fields_differ') return `Felder geändert: ${(m.fields || []).join(', ')}`;
  if (m.reason === 'no_audit_row') return 'kein Eintrag im Prüfprotokoll';
  if (m.reason === 'row_missing') return 'Datensatz fehlt, ohne Löschung durch die Aufbewahrung';
  return m.reason;
}

function mismatchBox(r) {
  const list = r.mismatches || [];
  const total = r.mismatch_count ?? list.length;
  return h('div', { testid: 'audit-verify-data' },
    h('strong', {}, `Daten weichen vom Prüfprotokoll ab: ${total} ${total === 1 ? 'Datensatz' : 'Datensätze'}.`),
    ' Diese Datensätze wurden außerhalb der Anwendung verändert.',
    h('ul', { class: 'verify-mismatches' }, list.map((m) => h('li', { testid: `audit-mismatch-${m.entity_id}` },
      `${ENTITY_DE[m.entity] ?? m.entity} `, h('span', { class: 'mono', title: m.entity_id }, shortId(m.entity_id)), `: ${mismatchText(m)}`))),
    total > list.length ? h('div', {}, `Die ersten ${list.length} sind aufgeführt.`) : null);
}
