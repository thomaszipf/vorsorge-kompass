import { h, table, pageHeader, section, loading, clear, fmtDate, statusBadge, todayIso, toast, button } from './ui.js';
import { api } from './api.js';
import { can } from './session.js';
import { openForm } from './dialog.js';
import { employeeName, employeeLink } from './components.js';

export async function renderEmployees(container, _params, ctx) {
  const actions = [];
  if (can('employee.create')) {
    actions.push(button('Neue/r Mitarbeiter/in', { class: 'btn btn-primary', testid: 'employees-new', onclick: () => newEmployee(ctx) }));
  }
  container.append(pageHeader('Mitarbeitende', 'Stammdaten, Tätigkeiten und Vorsorgestatus.', actions));

  const search = h('input', { type: 'search', id: 'employees-search', testid: 'employees-search', placeholder: 'Name, Personalnummer oder Abteilung', autocomplete: 'off' });
  const listBox = h('div', {}, loading());
  container.append(section('Liste', null,
    h('div', { class: 'toolbar' },
      h('div', { class: 'field field-inline grow' }, h('label', { for: 'employees-search' }, 'Suche'), search)),
    listBox));

  let timer = null;
  let seq = 0;
  async function load() {
    const my = ++seq;
    try {
      const r = await api.get('/employees', { q: search.value.trim() });
      if (my !== seq) return;
      clear(listBox).append(renderList(r.items || []));
    } catch (err) {
      if (my !== seq || err.status === 401) return;
      clear(listBox).append(h('div', { class: 'inline-error', role: 'alert' }, err.message));
    }
  }
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  await load();
}

function renderList(items) {
  return table([
    { label: 'Name', cell: (e) => employeeLink(e.id, employeeName(e), `employees-link-${e.id}`) },
    { label: 'Pers.-Nr.', cell: (e) => e.personnel_no, class: 'mono' },
    { label: 'Abteilung', cell: (e) => e.department || '–' },
    { label: 'Eintritt', cell: (e) => fmtDate(e.entry_date) },
    { label: 'Austritt', cell: (e) => fmtDate(e.exit_date) },
    { label: 'Nächster Termin', cell: (e) => h('span', { class: 'nowrap' }, fmtDate(e.next_due_on)) },
    { label: 'Status', cell: (e) => h('span', { class: 'badges' },
      e.blocked ? statusBadge('blocked', `employees-status-${e.id}`) : (e.status ? statusBadge(e.status, `employees-status-${e.id}`) : h('span', { class: 'muted' }, 'keine Vorsorge')),
      e.legal_hold ? h('span', { class: 'badge badge-outline' }, 'Legal Hold') : null) },
  ], items, {
    testid: 'employees-table',
    rowTestid: (e) => `employees-row-${e.personnel_no}`,
    rowAttrs: (e) => ({ dataset: { id: e.id, status: e.status || '', blocked: String(!!e.blocked) } }),
    empty: 'Keine Mitarbeitenden gefunden.',
    caption: 'Mitarbeitende',
  });
}

async function newEmployee(ctx) {
  const created = await openForm({
    prefix: 'employee-form',
    title: 'Neue/r Mitarbeiter/in',
    intro: 'Nur Stammdaten. Gesundheitsdaten oder Befunde werden nicht erfasst.',
    submitLabel: 'Anlegen',
    fields: [
      { name: 'personnel_no', label: 'Personalnummer', required: true, placeholder: 'z. B. P-1013' },
      { name: 'first_name', label: 'Vorname', required: true },
      { name: 'last_name', label: 'Nachname', required: true },
      { name: 'birth_date', label: 'Geburtsdatum', type: 'date', hint: 'optional' },
      { name: 'department', label: 'Abteilung', required: true },
      { name: 'entry_date', label: 'Eintrittsdatum', type: 'date', required: true, value: todayIso() },
    ],
    onSubmit: (v) => api.post('/employees', v),
  });
  // 201 returns the employee; accept a wrapped {employee} as well
  const id = created?.id || created?.employee?.id;
  if (id) {
    toast('Mitarbeiter/in angelegt.', 'success');
    ctx.navigate(`/employees/${id}`);
  }
}
