// Pieces shared by several pages.
import { h, table, fmtDate, statusBadge, kindBadge, dueBasisHint } from './ui.js';

export function employeeName(e) {
  if (!e) return '–';
  return [e.last_name, e.first_name].filter(Boolean).join(', ') || e.name || e.personnel_no || '–';
}

export function employeeLink(id, label, testid) {
  return h('a', { href: `#/employees/${encodeURIComponent(id)}`, testid }, label);
}

/** An occasion reference from the API may be a string or an object. */
export function occasionLabel(o) {
  if (!o) return '–';
  if (typeof o === 'string') return o;
  return o.occasion_title || o.title_de || o.title || o.occasion_code || o.code || '–';
}

/** Status shown for an obligation: blocking wins over the date status. */
export function obligationStatus(ob) {
  return statusBadge(ob.status);
}

export function blockingBadge(ob) {
  return ob.blocking ? statusBadge('blocked') : h('span', { class: 'muted' }, 'nein');
}

/** Obligation table (dashboard, plan). prefix gives the testids. */
export function obligationTable(items, prefix, opts = {}) {
  return table([
    { label: 'Fällig am', cell: (o) => h('span', {}, h('span', { class: 'nowrap' }, fmtDate(o.due_on)), dueBasisHint(o)) },
    { label: 'Mitarbeiter/in', cell: (o) => employeeLink(o.employee_id, o.employee_name || o.personnel_no) },
    { label: 'Pers.-Nr.', cell: (o) => o.personnel_no || '–', class: 'mono' },
    { label: 'Anlass', cell: (o) => h('span', {}, o.occasion_title || o.occasion_code, o.legal_ref ? h('span', { class: 'sub' }, o.legal_ref) : null) },
    { label: 'Art', cell: (o) => kindBadge(o.kind) },
    { label: 'Letzte Vorsorge', cell: (o) => fmtDate(o.last_check_on) },
    { label: 'Status', cell: (o) => h('span', { class: 'badges' }, obligationStatus(o), o.blocking ? statusBadge('blocked') : null) },
  ], items, {
    testid: `${prefix}-table`,
    rowTestid: (o) => `${prefix}-row-${o.employee_id}-${o.occasion_code}`,
    rowAttrs: (o) => ({ dataset: { status: o.status || '', kind: o.kind || '', blocking: String(!!o.blocking), occasion: o.occasion_code || '', employee: o.employee_id || '' } }),
    empty: opts.empty || 'Keine Einträge.',
    caption: opts.caption,
  });
}
