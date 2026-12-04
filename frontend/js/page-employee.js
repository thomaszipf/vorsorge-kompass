import { h, table, pageHeader, section, loading, clear, fmtDate, fmtDateTime, statusBadge, kindBadge, responseBadge, todayIso, toast, button, dueBasisHint, KIND_LABEL } from './ui.js';
import { api, getOccasions, occasionOf } from './api.js';
import { can, session } from './session.js';
import { openForm } from './dialog.js';
import { employeeName } from './components.js';

export async function renderEmployee(container, [id], ctx) {
  if (!id) return;
  const body = h('div', {}, loading());
  container.append(body);

  async function reload() {
    const [data, occasions] = await Promise.all([api.get(`/employees/${encodeURIComponent(id)}`), getOccasions()]);
    clear(container);
    draw(container, data, occasions, { reload: () => reload().catch(showLoadError), ctx });
  }
  function showLoadError(err) { if (err.status !== 401) toast(err.message); }
  await reload();
}

function occTitle(row, occasions) {
  const o = occasionOf(row, occasions);
  return row.occasion_title || o?.title_de || row.occasion_code || '–';
}
function occCode(row, occasions) {
  return row.occasion_code || occasionOf(row, occasions)?.code || '';
}
function occKind(row, occasions) {
  return row.kind || occasionOf(row, occasions)?.kind;
}

function draw(container, data, occasions, env) {
  const emp = data.employee || {};
  const exposures = data.exposures || [];
  const obligations = data.obligations || [];
  const checks = data.checks || [];
  const offers = data.offers || [];
  const blocking = obligations.filter((o) => o.blocking);

  // ---------- header ----------
  const actions = [];
  if (can('record.view')) {
    actions.push(h('a', {
      class: 'btn', href: `/api/employees/${encodeURIComponent(emp.id)}/record?format=html`, target: '_blank', rel: 'noopener', testid: 'employee-print-record',
    }, 'Vorsorgekartei drucken'));
  }
  if (can('employee.update')) actions.push(button('Austritt / Abteilung', { testid: 'employee-edit', onclick: () => editEmployee(emp, env) }));
  if (can('employee.correct')) actions.push(button('Stammdaten korrigieren', { testid: 'employee-correct', onclick: () => correctEmployee(emp, env) }));
  if (can('employee.rehire') && emp.exit_date) actions.push(button('Wiedereinstellung', { testid: 'employee-rehire', onclick: () => rehireEmployee(emp, occasions, env) }));
  if (can('legal_hold.set')) actions.push(button('Legal Hold', { testid: 'employee-legal-hold', onclick: () => legalHold(emp, env) }));

  container.append(
    h('nav', { class: 'breadcrumb', 'aria-label': 'Brotkrumen' }, h('a', { href: '#/employees', testid: 'employee-back' }, '← Mitarbeitende')),
    pageHeader(employeeName(emp), `${emp.personnel_no || ''} · ${emp.department || ''}`, actions));

  if (blocking.length) {
    container.append(h('div', { class: 'block-banner', role: 'alert', testid: 'employee-blocked-banner' },
      h('div', { class: 'block-icon', 'aria-hidden': 'true' }, '!'),
      h('div', {},
        h('strong', { class: 'block-title' }, 'Tätigkeit gesperrt – Pflichtvorsorge fehlt'),
        h('p', {}, 'Die Tätigkeit darf erst nach der Pflichtvorsorge ausgeübt werden (§ 4 Abs. 2 ArbMedVV). Fehlend:'),
        h('ul', { testid: 'employee-blocked-occasions' }, blocking.map((o) =>
          h('li', { dataset: { occasion: o.occasion_code } }, h('strong', {}, o.occasion_title || o.occasion_code),
            o.legal_ref ? ` (${o.legal_ref})` : '', o.due_on ? ` – fällig am ${fmtDate(o.due_on)}` : ''))))));
  }

  // ---------- master data ----------
  const open = obligations.filter((o) => o.status !== 'ended' && o.due_on).map((o) => o.due_on).sort();
  container.append(section('Stammdaten', null,
    h('dl', { class: 'facts', testid: 'employee-master' },
      fact('Personalnummer', emp.personnel_no, 'employee-personnel-no'),
      fact('Name', employeeName(emp), 'employee-name'),
      fact('Geburtsdatum', fmtDate(emp.birth_date), 'employee-birth-date'),
      fact('Abteilung', emp.department, 'employee-department'),
      fact('Eintritt', fmtDate(emp.entry_date), 'employee-entry-date'),
      fact('Austritt', fmtDate(emp.exit_date), 'employee-exit-date'),
      fact('Nächster Termin', fmtDate(open[0]), 'employee-next-due'),
      fact('Legal Hold', emp.legal_hold ? 'ja – Löschung gesperrt' : 'nein', 'employee-legal-hold-state'))));

  // ---------- exposures ----------
  const expActions = can('exposure.create')
    ? [button('Tätigkeit hinzufügen', { class: 'btn btn-primary', testid: 'employee-add-exposure', onclick: () => addExposure(emp, occasions, env) })]
    : [];
  container.append(section('Tätigkeiten und Gefährdungen', expActions,
    table([
      { label: 'Anlass', cell: (x) => h('span', {}, occTitle(x, occasions), h('span', { class: 'sub' }, occasionOf(x, occasions)?.legal_ref || '')) },
      { label: 'Art', cell: (x) => kindBadge(occKind(x, occasions)) },
      { label: 'Beginn', cell: (x) => fmtDate(x.start_date) },
      { label: 'Ende', cell: (x) => h('span', {}, x.end_date ? fmtDate(x.end_date) : h('span', { class: 'muted' }, 'laufend'),
        x.ended_by_exit && x.end_date ? h('span', { class: 'sub' }, 'durch Austritt') : null) },
      { label: 'Notiz', cell: (x) => h('span', {}, x.note || '–', rowHistory(x, `exposures-history-${x.id}`)) },
      { label: 'Status', cell: (x) => rowState(x, `exposures-state-${x.id}`) },
      { label: 'Aktion', class: 'col-actions', cell: (x) => exposureActions(x, emp, occasions, env) },
    ], exposures, {
      testid: 'employee-exposures-table',
      rowTestid: (x) => `exposures-row-${occCode(x, occasions)}`,
      rowAttrs: (x) => ({
        class: isOld(x) ? 'row-superseded' : null,
        dataset: { id: x.id, ended: String(!!x.end_date), superseded: String(!!x.superseded_by), voided: String(!!x.voided) },
      }),
      empty: 'Keine Tätigkeit mit Vorsorgeanlass erfasst.',
      caption: 'Tätigkeiten',
    })));

  // ---------- obligations ----------
  container.append(section('Vorsorgepflichten', null,
    table([
      { label: 'Anlass', cell: (o) => h('span', {}, o.occasion_title || o.occasion_code, o.legal_ref ? h('span', { class: 'sub' }, o.legal_ref) : null) },
      { label: 'Art', cell: (o) => o.post_exposure ? h('span', { class: 'badges' }, kindBadge(o.kind), h('span', { class: 'badge badge-outline', testid: `obligations-post-exposure-${o.occasion_code}`, title: 'Nachgehende Vorsorge nach Ende der Tätigkeit (§ 5 Abs. 3 ArbMedVV)' }, 'nachgehend')) : kindBadge(o.kind) },
      { label: 'Letzte Vorsorge', cell: (o) => fmtDate(o.last_check_on) },
      { label: 'Fällig am', cell: (o) => h('span', {}, h('span', { class: 'nowrap', testid: `obligations-due-${o.occasion_code}` }, fmtDate(o.due_on)), dueBasisHint(o, `obligations-basis-${o.occasion_code}`)) },
      { label: 'Status', cell: (o) => statusBadge(o.status, `obligations-status-${o.occasion_code}`) },
      { label: 'Sperre', cell: (o) => o.blocking ? statusBadge('blocked', `obligations-blocking-${o.occasion_code}`) : h('span', { class: 'muted', testid: `obligations-blocking-${o.occasion_code}` }, 'nein') },
      { label: 'Angebot', cell: (o) => offerState(o.offer_state) },
      { label: 'Aktion', class: 'col-actions', cell: (o) => obligationActions(o, emp, exposures, occasions, offers, env) },
    ], obligations, {
      testid: 'employee-obligations-table',
      rowTestid: (o) => `obligations-row-${o.occasion_code}`,
      rowAttrs: (o) => ({ class: o.blocking ? 'row-blocked' : null, dataset: { status: o.status || '', kind: o.kind || '', blocking: String(!!o.blocking), basis: o.due_basis || '' } }),
      empty: 'Keine Vorsorgepflichten – es ist keine Tätigkeit mit Vorsorgeanlass erfasst.',
      caption: 'Vorsorgepflichten',
    })));

  // ---------- offers ----------
  const offerActions = can('offer.create')
    ? [button('Angebot senden', { testid: 'employee-send-offer', onclick: () => sendOffer(emp, exposures, occasions, env) })]
    : [];
  container.append(section('Angebote', offerActions, offersTable(offers, occasions, env)));

  // ---------- checks ----------
  const checkActions = can('check.create')
    ? [button('Vorsorge erfassen', { class: 'btn btn-primary', testid: 'employee-record-check', onclick: () => recordCheck(emp, exposures, occasions, env) })]
    : [];
  container.append(section('Durchgeführte Vorsorge', checkActions,
    h('p', { class: 'muted small' }, 'Nur die Bescheinigung über die Vorsorge (§ 6 Abs. 3 ArbMedVV). Befunde bleiben bei der Ärztin oder dem Arzt.'),
    checksTable(checks, occasions, env)));
}

function fact(label, value, testid) {
  return h('div', { class: 'fact' }, h('dt', {}, label), h('dd', { testid }, value || '–'));
}

/** A row that a correction replaced or a void cancelled. */
function isOld(r) {
  return !!(r.superseded_by || r.voided);
}

/** Badge for exposure, offer and check rows: storniert, ersetzt or gültig. */
function rowState(r, testid) {
  if (r.voided) return h('span', { class: 'badge badge-grey', testid, title: r.void_reason ? `Grund: ${r.void_reason}` : null }, 'storniert');
  if (r.superseded_by) return h('span', { class: 'badge badge-grey', testid }, 'ersetzt');
  return h('span', { class: 'badge badge-green', testid }, 'gültig');
}

/** Correction and void reasons of a row, as small text. */
function rowHistory(r, testid) {
  const parts = [];
  if (r.supersedes_id) parts.push(`Korrektur. Grund: ${r.correction_reason || '–'}`);
  if (r.voided) parts.push(`Storniert${r.voided_at ? ` am ${fmtDateTime(r.voided_at)}` : ''}. Grund: ${r.void_reason || '–'}`);
  return parts.length ? h('span', { class: 'sub correction-note', testid }, parts.join(' · ')) : null;
}

function exposureActions(x, emp, occasions, env) {
  if (isOld(x)) return null;
  const out = [];
  if (!x.end_date && can('exposure.end')) {
    out.push(button('Tätigkeit beenden', { class: 'btn btn-sm', testid: `exposures-end-${occCode(x, occasions)}`, dataset: { id: x.id }, onclick: () => endExposure(x, occasions, env) }));
  }
  if (x.end_date && !emp.exit_date && can('exposure.reopen')) {
    out.push(button('Wieder aufnehmen', { class: 'btn btn-sm', testid: `exposures-reopen-${x.id}`, onclick: () => reopenExposure(x, occasions, env) }));
  }
  if (can('exposure.correct')) {
    out.push(button('Korrigieren', { class: 'btn btn-sm', testid: `exposures-correct-${x.id}`, onclick: () => correctExposure(x, occasions, env) }));
  }
  if (can('exposure.void')) {
    out.push(button('Stornieren', { class: 'btn btn-sm', testid: `exposures-void-${x.id}`, onclick: () => voidExposure(x, occasions, env) }));
  }
  return out.length ? h('div', { class: 'row-actions' }, out) : null;
}

function offerState(s) {
  if (!s) return h('span', { class: 'muted' }, '–');
  if (typeof s === 'string') return s;
  return h('span', {}, s.offered_on ? `angeboten ${fmtDate(s.offered_on)} ` : '', responseBadge(s.response));
}

function obligationActions(o, emp, exposures, occasions, offers, env) {
  const out = [];
  if (can('check.create') && o.status !== 'ended' && o.status !== 'done') {
    out.push(button('Vorsorge erfassen', { class: 'btn btn-sm', testid: `obligations-check-${o.occasion_code}`, onclick: () => recordCheck(emp, exposures, occasions, env, o.occasion_code) }));
  }
  if (can('offer.create') && (o.kind === 'offer' || o.post_exposure || o.status === 'ended')) {
    out.push(button('Angebot senden', { class: 'btn btn-sm', testid: `obligations-offer-${o.occasion_code}`, onclick: () => sendOffer(emp, exposures, occasions, env, o.occasion_code) }));
  }
  return out.length ? h('div', { class: 'row-actions' }, out) : null;
}

// ---------- offers ----------

function offersTable(offers, occasions, env) {
  // The latest valid row per (occasion, offered_on) counts. The API marks it `latest`;
  // without that flag (old API), a pending row is open when no answer row exists.
  const key = (r) => `${occCode(r, occasions)}|${r.offered_on}`;
  const answered = new Set(offers.filter((r) => !r.voided && r.response && r.response !== 'pending').map(key));
  const isLatest = (r) => (r.latest !== undefined ? r.latest : !(r.response === 'pending' && answered.has(key(r))));
  const rows = [...offers].sort((a, b) =>
    String(b.offered_on).localeCompare(String(a.offered_on)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return table([
    { label: 'Anlass', cell: (r) => occTitle(r, occasions) },
    { label: 'Art', cell: (r) => kindBadge(occKind(r, occasions)) },
    { label: 'Angeboten am', cell: (r) => fmtDate(r.offered_on) },
    { label: 'Antwort', cell: (r) => responseBadge(r.response) },
    { label: 'Antwort am', cell: (r) => h('span', {}, fmtDate(r.responded_on), rowHistory(r, `offers-history-${r.id}`)) },
    { label: 'Status', cell: (r) => (r.voided ? rowState(r, `offers-state-${r.id}`) : null) },
    { label: 'Aktion', class: 'col-actions', cell: (r) => {
      if (r.voided || !isLatest(r)) return null;
      const out = [];
      if (r.response === 'pending' && can('offer.respond')) {
        out.push(button('Antwort erfassen', { class: 'btn btn-sm', testid: `offers-respond-${occCode(r, occasions)}`, dataset: { id: r.id }, onclick: () => recordResponse(r, occasions, env) }));
      }
      if (r.response !== 'pending' && can('offer.correct')) {
        out.push(button('Antwort korrigieren', { class: 'btn btn-sm', testid: `offers-correct-${r.id}`, onclick: () => correctResponse(r, occasions, env) }));
      }
      if (can('offer.void')) {
        out.push(button(r.response === 'pending' ? 'Angebot stornieren' : 'Antwort stornieren', { class: 'btn btn-sm', testid: `offers-void-${r.id}`, onclick: () => voidOffer(r, occasions, env) }));
      }
      return out.length ? h('div', { class: 'row-actions' }, out) : null;
    } },
  ], rows, {
    testid: 'employee-offers-table',
    rowTestid: (r) => `offers-row-${occCode(r, occasions)}`,
    rowAttrs: (r) => ({ class: r.voided ? 'row-superseded' : null, dataset: { id: r.id, response: r.response || '', offeredOn: r.offered_on || '', voided: String(!!r.voided), latest: String(!!isLatest(r) && !r.voided) } }),
    empty: 'Noch keine Angebote.',
    caption: 'Angebote',
  });
}

// ---------- checks ----------

function checksTable(checks, occasions, env) {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const supersededBy = new Map();
  for (const c of checks) if (c.supersedes_id) supersededBy.set(c.supersedes_id, c);
  const rows = [...checks].sort((a, b) =>
    String(b.performed_on).localeCompare(String(a.performed_on)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const strike = (text) => h('span', { class: 'strike' }, text);
  return table([
    { label: 'Datum', cell: (c) => strike(fmtDate(c.performed_on)) },
    { label: 'Anlass', cell: (c) => h('span', {}, strike(occTitle(c, occasions)),
      supersededBy.has(c.id) ? h('span', { class: 'sub correction-note', testid: `checks-superseded-reason-${c.id}` },
        `Ersetzt am ${fmtDateTime(supersededBy.get(c.id).created_at)}. Grund: ${supersededBy.get(c.id).correction_reason || '–'}`) : null,
      c.supersedes_id ? h('span', { class: 'sub' }, `Korrektur von ${fmtDate(byId.get(c.supersedes_id)?.performed_on)}. Grund: ${c.correction_reason || '–'}`) : null,
      c.voided ? h('span', { class: 'sub correction-note', testid: `checks-void-reason-${c.id}` },
        `Storniert${c.voided_at ? ` am ${fmtDateTime(c.voided_at)}` : ''}. Grund: ${c.void_reason || '–'}`) : null) },
    { label: 'Ärztin / Arzt', cell: (c) => strike(c.physician_name || '–') },
    { label: 'Bescheinigung', cell: (c) => strike(c.certificate_issued ? 'ausgestellt' : 'nicht ausgestellt') },
    { label: 'Nächster Termin', cell: (c) => strike(fmtDate(c.next_due_on)) },
    { label: 'Status', cell: (c) => (c.voided
      ? h('span', { class: 'badge badge-grey', testid: `checks-state-${c.id}` }, 'storniert')
      : supersededBy.has(c.id)
        ? h('span', { class: 'badge badge-grey', testid: `checks-state-${c.id}` }, 'ersetzt')
        : h('span', { class: 'badge badge-green', testid: `checks-state-${c.id}` }, 'gültig')) },
    { label: 'Aktion', class: 'col-actions', cell: (c) => {
      if (supersededBy.has(c.id) || c.voided) return null;
      const out = [];
      if (can('check.correct')) out.push(button('Korrigieren', { class: 'btn btn-sm', testid: `checks-correct-${c.id}`, onclick: () => correctCheck(c, occasions, env) }));
      if (can('check.void')) out.push(button('Stornieren', { class: 'btn btn-sm', testid: `checks-void-${c.id}`, onclick: () => voidCheck(c, occasions, env) }));
      return out.length ? h('div', { class: 'row-actions' }, out) : null;
    } },
  ], rows, {
    testid: 'employee-checks-table',
    rowTestid: (c) => `checks-row-${c.id}`,
    rowAttrs: (c) => ({ class: supersededBy.has(c.id) || c.voided ? 'row-superseded' : null, dataset: { occasion: occCode(c, occasions), superseded: String(supersededBy.has(c.id)), voided: String(!!c.voided), performedOn: c.performed_on || '' } }),
    empty: 'Noch keine Vorsorge erfasst.',
    caption: 'Durchgeführte Vorsorge',
  });
}

// ---------- dialogs ----------

function occasionInfo(occasions) {
  return (code) => {
    const o = occasions.find((x) => x.code === code);
    if (!o) return null;
    return h('div', { class: 'occ-info' },
      kindBadge(o.kind),
      h('span', { class: 'legal-ref' }, o.legal_ref || ''),
      o.first_before_start && o.kind === 'mandatory' ? h('p', { class: 'small' }, 'Pflichtvorsorge vor Aufnahme der Tätigkeit – ohne sie ist die Tätigkeit gesperrt.') : null);
  };
}

function occasionOptions(list) {
  return list.map((o) => ({ value: o.code, label: `${o.title_de} – ${KIND_LABEL[o.kind] || o.kind}` }));
}

/** Occasions of the employee's exposures (unique, current catalog entries). */
function exposureOccasions(exposures, occasions, onlyOpen = false) {
  const codes = new Set(exposures.filter((x) => !isOld(x) && (!onlyOpen || !x.end_date)).map((x) => occCode(x, occasions)));
  return occasions.filter((o) => codes.has(o.code));
}

async function addExposure(emp, occasions, env) {
  const active = occasions.filter((o) => o.active !== false).sort((a, b) => a.title_de.localeCompare(b.title_de, 'de'));
  const r = await openForm({
    prefix: 'exposure-form',
    title: 'Tätigkeit hinzufügen',
    intro: 'Eine Tätigkeit mit Gefährdung löst einen Vorsorgeanlass aus.',
    submitLabel: 'Hinzufügen',
    fields: [
      { name: 'occasion_code', label: 'Vorsorgeanlass', type: 'select', required: true, placeholder: 'Bitte wählen …', options: occasionOptions(active), describe: occasionInfo(occasions) },
      { name: 'start_date', label: 'Beginn der Tätigkeit', type: 'date', required: true, value: todayIso() },
      { name: 'note', label: 'Notiz', type: 'textarea', hint: 'optional, z. B. Arbeitsplatz oder Maschine – keine Namen, keine Gesundheitsdaten (wird dauerhaft protokolliert)' },
    ],
    onSubmit: (v) => api.post(`/employees/${emp.id}/exposures`, v),
  });
  if (r) { toast('Tätigkeit hinzugefügt.', 'success'); env.reload(); }
}

async function endExposure(x, occasions, env) {
  const r = await openForm({
    prefix: 'exposure-end-form',
    title: 'Tätigkeit beenden',
    intro: `${occTitle(x, occasions)} – seit ${fmtDate(x.start_date)}`,
    submitLabel: 'Beenden',
    fields: [{ name: 'end_date', label: 'Ende der Tätigkeit', type: 'date', required: true, value: todayIso() }],
    onSubmit: (v) => api.post(`/exposures/${x.id}/end`, v),
  });
  if (r) { toast('Tätigkeit beendet.', 'success'); env.reload(); }
}

async function sendOffer(emp, exposures, occasions, env, preselect) {
  const list = exposureOccasions(exposures, occasions);
  const r = await openForm({
    prefix: 'offer-form',
    title: 'Angebot senden',
    intro: 'Das Angebot ist zu wiederholen, auch wenn es abgelehnt wurde.',
    submitLabel: 'Angebot erfassen',
    fields: [
      { name: 'occasion_code', label: 'Vorsorgeanlass', type: 'select', required: true, placeholder: 'Bitte wählen …', options: occasionOptions(list), value: preselect, describe: occasionInfo(occasions) },
      { name: 'offered_on', label: 'Angeboten am', type: 'date', required: true, value: todayIso() },
    ],
    onSubmit: (v) => api.post(`/employees/${emp.id}/offers`, v),
  });
  if (r) { toast('Angebot erfasst.', 'success'); env.reload(); }
}

async function recordResponse(offer, occasions, env) {
  const r = await openForm({
    prefix: 'response-form',
    title: 'Antwort auf Angebot erfassen',
    intro: `${occTitle(offer, occasions)} – angeboten am ${fmtDate(offer.offered_on)}`,
    submitLabel: 'Antwort speichern',
    fields: [
      { name: 'response', label: 'Antwort', type: 'select', required: true, placeholder: 'Bitte wählen …', options: [{ value: 'accepted', label: 'angenommen' }, { value: 'declined', label: 'abgelehnt' }] },
      { name: 'responded_on', label: 'Antwort am', type: 'date', required: true, value: todayIso() },
    ],
    onSubmit: (v) => api.post(`/offers/${offer.id}/response`, v),
  });
  if (r) { toast('Antwort gespeichert.', 'success'); env.reload(); }
}

function checkFields(list, occasions, initial = {}) {
  return [
    { name: 'occasion_code', label: 'Vorsorgeanlass', type: 'select', required: true, placeholder: 'Bitte wählen …', options: occasionOptions(list), value: initial.occasion_code, describe: occasionInfo(occasions), disabled: initial.lockOccasion },
    { name: 'performed_on', label: 'Datum der Vorsorge', type: 'date', required: true, value: initial.performed_on || todayIso(), hint: 'nicht in der Zukunft' },
    { name: 'physician_name', label: 'Ärztin / Arzt', required: true, value: initial.physician_name || session.user?.display_name || '' },
    { name: 'certificate_issued', label: 'Vorsorgebescheinigung ausgestellt', type: 'checkbox', value: initial.certificate_issued ?? true },
    { name: 'next_due_on', label: 'Nächster Termin', type: 'date', value: initial.next_due_on || '', hint: 'optional – leer lassen, dann gilt das Intervall aus dem Katalog' },
  ];
}

async function recordCheck(emp, exposures, occasions, env, preselect) {
  const list = exposureOccasions(exposures, occasions);
  const r = await openForm({
    prefix: 'check-form',
    title: 'Vorsorge erfassen',
    intro: 'Erfasst wird nur, dass die Vorsorge stattgefunden hat – keine Befunde.',
    submitLabel: 'Vorsorge speichern',
    fields: checkFields(list, occasions, { occasion_code: preselect }),
    onSubmit: (v) => api.post(`/employees/${emp.id}/checks`, v),
  });
  if (r) { toast('Vorsorge gespeichert.', 'success'); env.reload(); }
}

async function correctCheck(c, occasions, env) {
  const code = occCode(c, occasions);
  const o = occasions.find((x) => x.code === code);
  const r = await openForm({
    prefix: 'correct-form',
    title: 'Vorsorge korrigieren',
    intro: 'Die Korrektur wird als neuer Eintrag gespeichert. Der alte Eintrag bleibt sichtbar und wird als ersetzt markiert.',
    submitLabel: 'Korrektur speichern',
    fields: [
      ...checkFields(o ? [o] : [], occasions, { ...c, occasion_code: code, lockOccasion: true }),
      { name: 'correction_reason', label: 'Grund der Korrektur', type: 'textarea', required: true },
    ],
    onSubmit: (v) => api.post(`/checks/${c.id}/correct`, { ...v, occasion_code: code }),
  });
  if (r) { toast('Korrektur gespeichert.', 'success'); env.reload(); }
}

async function editEmployee(emp, env) {
  const r = await openForm({
    prefix: 'exit-form',
    title: 'Austritt und Abteilung',
    intro: 'Mit dem Austritt enden alle laufenden Tätigkeiten. Wird der Austritt verschoben oder zurückgenommen, folgen die Tätigkeiten, die der Austritt beendet hat. Bei krebserzeugenden Stoffen folgt nachgehende Vorsorge.',
    submitLabel: 'Speichern',
    fields: [
      { name: 'exit_date', label: 'Austrittsdatum', type: 'date', value: emp.exit_date || '', keepEmpty: true },
      { name: 'department', label: 'Abteilung', required: true, value: emp.department || '' },
      { name: 'reason', label: 'Begründung', type: 'textarea', hint: 'Pflicht, wenn Sie ein vorhandenes Austrittsdatum ändern oder entfernen – keine Namen, keine Gesundheitsdaten (wird dauerhaft protokolliert)' },
    ],
    onSubmit: (v) => {
      const body = {};
      const exitChanged = (v.exit_date || null) !== (emp.exit_date || null);
      if (exitChanged) body.exit_date = v.exit_date || null;
      if (v.department !== emp.department) body.department = v.department;
      if (!Object.keys(body).length) return true;
      if (exitChanged && emp.exit_date && !v.reason) {
        throw new Error('Bitte geben Sie eine Begründung an, wenn Sie ein Austrittsdatum ändern oder entfernen.');
      }
      if (v.reason) body.reason = v.reason;
      return api.patch(`/employees/${emp.id}`, body);
    },
  });
  if (r) { toast('Stammdaten gespeichert.', 'success'); env.reload(); }
}

export async function legalHold(emp, env) {
  const r = await openForm({
    prefix: 'hold-form',
    title: 'Legal Hold',
    intro: `${employeeName(emp)}${emp.personnel_no ? ` (${emp.personnel_no})` : ''}. Unter Legal Hold werden die Daten auch nach Fristablauf nicht gelöscht.`,
    submitLabel: 'Speichern',
    fields: [
      { name: 'legal_hold', label: 'Legal Hold aktiv', type: 'checkbox', value: !!emp.legal_hold },
      { name: 'reason', label: 'Begründung', type: 'textarea', required: true, hint: 'Aktenzeichen oder Anlass – keine Namen (wird dauerhaft protokolliert)' },
    ],
    onSubmit: (v) => api.post(`/employees/${emp.id}/legal-hold`, v),
  });
  if (r) { toast('Legal Hold gespeichert.', 'success'); env.reload(); }
  return r;
}

// ---------- corrections and voids (version 0.5) ----------

const REASON_HINT = 'Pflichtfeld – keine Namen, keine Gesundheitsdaten (wird dauerhaft protokolliert)';
const reasonField = (name = 'reason', label = 'Grund') => ({ name, label, type: 'textarea', required: true, hint: REASON_HINT });

async function voidCheck(c, occasions, env) {
  const r = await openForm({
    prefix: 'check-void-form',
    title: 'Vorsorge stornieren',
    intro: `${occTitle(c, occasions)} am ${fmtDate(c.performed_on)}. Stornieren Sie nur einen Eintrag, der so nicht stattgefunden hat, z. B. bei der falschen Person. Der Eintrag bleibt sichtbar und zählt nicht mehr.`,
    submitLabel: 'Stornieren',
    danger: true,
    fields: [reasonField()],
    onSubmit: (v) => api.post(`/checks/${c.id}/void`, { reason: v.reason }),
  });
  if (r) { toast('Vorsorge storniert.', 'success'); env.reload(); }
}

async function voidOffer(o, occasions, env) {
  const whole = o.response === 'pending';
  const r = await openForm({
    prefix: 'offer-void-form',
    title: whole ? 'Angebot stornieren' : 'Antwort stornieren',
    intro: whole
      ? `${occTitle(o, occasions)} – angeboten am ${fmtDate(o.offered_on)}. Das Angebot zählt danach nicht mehr.`
      : `${occTitle(o, occasions)} – angeboten am ${fmtDate(o.offered_on)}. Die Antwort zählt danach nicht mehr; das Angebot ist wieder offen.`,
    submitLabel: 'Stornieren',
    danger: true,
    fields: [reasonField()],
    onSubmit: (v) => api.post(`/offers/${o.id}/void`, { reason: v.reason }),
  });
  if (r) { toast(whole ? 'Angebot storniert.' : 'Antwort storniert.', 'success'); env.reload(); }
}

async function correctResponse(o, occasions, env) {
  const r = await openForm({
    prefix: 'offer-correct-form',
    title: 'Antwort korrigieren',
    intro: `${occTitle(o, occasions)} – angeboten am ${fmtDate(o.offered_on)}. Die Korrektur wird als neuer Eintrag gespeichert.`,
    submitLabel: 'Korrektur speichern',
    fields: [
      { name: 'response', label: 'Antwort', type: 'select', required: true, placeholder: 'Bitte wählen …', value: o.response, options: [{ value: 'accepted', label: 'angenommen' }, { value: 'declined', label: 'abgelehnt' }] },
      { name: 'responded_on', label: 'Antwort am', type: 'date', required: true, value: o.responded_on || todayIso(), hint: 'nicht in der Zukunft' },
      reasonField('correction_reason', 'Grund der Korrektur'),
    ],
    onSubmit: (v) => api.post(`/offers/${o.id}/correct`, v),
  });
  if (r) { toast('Antwort korrigiert.', 'success'); env.reload(); }
}

async function correctEmployee(emp, env) {
  const fields = ['personnel_no', 'first_name', 'last_name', 'birth_date', 'entry_date'];
  const r = await openForm({
    prefix: 'employee-correct-form',
    title: 'Stammdaten korrigieren',
    intro: 'Für Tippfehler und Änderungen wie einen neuen Nachnamen. Das Prüfprotokoll vermerkt, welche Felder sich geändert haben; Namen und Geburtsdatum stehen nicht im Protokoll.',
    submitLabel: 'Korrektur speichern',
    fields: [
      { name: 'personnel_no', label: 'Personalnummer', required: true, value: emp.personnel_no || '' },
      { name: 'first_name', label: 'Vorname', required: true, value: emp.first_name || '' },
      { name: 'last_name', label: 'Nachname', required: true, value: emp.last_name || '' },
      { name: 'birth_date', label: 'Geburtsdatum', type: 'date', value: emp.birth_date || '', keepEmpty: true },
      { name: 'entry_date', label: 'Eintrittsdatum', type: 'date', required: true, value: emp.entry_date || '' },
      reasonField(),
    ],
    onSubmit: (v) => {
      const body = {};
      for (const f of fields) if ((v[f] ?? null) !== (emp[f] ?? null)) body[f] = v[f] ?? null;
      if (!Object.keys(body).length) throw new Error('Sie haben nichts geändert.');
      return api.post(`/employees/${emp.id}/correct`, { ...body, reason: v.reason });
    },
  });
  if (r) { toast('Stammdaten korrigiert.', 'success'); env.reload(); }
}

async function rehireEmployee(emp, occasions, env) {
  const active = occasions.filter((o) => o.active !== false).sort((a, b) => a.title_de.localeCompare(b.title_de, 'de'));
  const r = await openForm({
    prefix: 'rehire-form',
    title: 'Wiedereinstellung',
    intro: `Ausgetreten am ${fmtDate(emp.exit_date)}. Der Austritt wird aufgehoben, das Eintrittsdatum wird das Datum der Wiedereinstellung. Die Tätigkeiten der ersten Beschäftigung bleiben beendet.`,
    submitLabel: 'Wiedereinstellen',
    fields: [
      { name: 'rehire_date', label: 'Wiedereinstellung am', type: 'date', required: true, value: todayIso() },
      { name: 'occasion_code', label: 'Neue Tätigkeit (optional)', type: 'select', placeholder: 'keine', options: occasionOptions(active), describe: occasionInfo(occasions) },
      { name: 'reason', label: 'Notiz', type: 'textarea', hint: 'optional – keine Namen, keine Gesundheitsdaten (wird dauerhaft protokolliert)' },
    ],
    onSubmit: (v) => api.post(`/employees/${emp.id}/rehire`, {
      rehire_date: v.rehire_date,
      reason: v.reason || null,
      exposures: v.occasion_code ? [{ occasion_code: v.occasion_code, start_date: v.rehire_date }] : [],
    }),
  });
  if (r) { toast('Wiedereinstellung gespeichert.', 'success'); env.reload(); }
}

async function correctExposure(x, occasions, env) {
  const active = occasions.filter((o) => o.active !== false).sort((a, b) => a.title_de.localeCompare(b.title_de, 'de'));
  const r = await openForm({
    prefix: 'exposure-correct-form',
    title: 'Tätigkeit korrigieren',
    intro: 'Für einen falschen Beginn, ein falsches Ende oder einen falschen Anlass. Die Korrektur wird als neuer Eintrag gespeichert; der alte bleibt sichtbar.',
    submitLabel: 'Korrektur speichern',
    fields: [
      { name: 'occasion_code', label: 'Vorsorgeanlass', type: 'select', required: true, placeholder: 'Bitte wählen …', options: occasionOptions(active), value: occCode(x, occasions), describe: occasionInfo(occasions) },
      { name: 'start_date', label: 'Beginn der Tätigkeit', type: 'date', required: true, value: x.start_date || '' },
      { name: 'end_date', label: 'Ende der Tätigkeit', type: 'date', value: x.end_date || '', hint: 'leer = läuft noch' },
      { name: 'note', label: 'Notiz', type: 'textarea', value: x.note || '', hint: 'optional – keine Namen, keine Gesundheitsdaten' },
      reasonField('correction_reason', 'Grund der Korrektur'),
    ],
    onSubmit: (v) => api.post(`/exposures/${x.id}/correct`, v),
  });
  if (r) { toast('Tätigkeit korrigiert.', 'success'); env.reload(); }
}

async function reopenExposure(x, occasions, env) {
  const r = await openForm({
    prefix: 'exposure-reopen-form',
    title: 'Tätigkeit wieder aufnehmen',
    intro: `${occTitle(x, occasions)} – beendet am ${fmtDate(x.end_date)}. Das Ende wird entfernt; die Tätigkeit läuft wieder.`,
    submitLabel: 'Wieder aufnehmen',
    fields: [reasonField()],
    onSubmit: (v) => api.post(`/exposures/${x.id}/reopen`, { reason: v.reason }),
  });
  if (r) { toast('Tätigkeit läuft wieder.', 'success'); env.reload(); }
}

async function voidExposure(x, occasions, env) {
  const r = await openForm({
    prefix: 'exposure-void-form',
    title: 'Tätigkeit stornieren',
    intro: `${occTitle(x, occasions)} – seit ${fmtDate(x.start_date)}. Stornieren Sie nur eine Tätigkeit, die es so nicht gab, z. B. bei der falschen Person. Der Eintrag bleibt sichtbar und zählt nicht mehr.`,
    submitLabel: 'Stornieren',
    danger: true,
    fields: [reasonField()],
    onSubmit: (v) => api.post(`/exposures/${x.id}/void`, { reason: v.reason }),
  });
  if (r) { toast('Tätigkeit storniert.', 'success'); env.reload(); }
}
