import { h, table, pageHeader, section, loading, clear, fmtDate } from './ui.js';
import { api } from './api.js';
import { employeeName, employeeLink, occasionLabel, obligationTable } from './components.js';

const TILES = [
  { key: 'overdue', label: 'Überfällig', tone: 'red', hint: 'Vorsorge-Termin überschritten' },
  { key: 'blocked', label: 'Gesperrt', tone: 'red', hint: 'Tätigkeit ohne Pflichtvorsorge' },
  { key: 'due_soon', label: 'Bald fällig', tone: 'amber', hint: 'fällig in den nächsten 60 Tagen' },
  { key: 'offers_pending', label: 'Offene Angebote', tone: 'neutral', hint: 'angeboten, Vorsorge steht aus' },
  { key: 'employees', label: 'Mitarbeitende', tone: 'neutral', hint: 'im Bestand' },
];

export async function renderDashboard(container) {
  container.append(pageHeader('Übersicht', 'Was jetzt zu tun ist: Sperren, überfällige und bald fällige Vorsorge.'));
  const body = h('div', { class: 'stack' }, loading());
  container.append(body);
  const d = await api.get('/dashboard');
  const counts = d.counts || {};
  clear(body);

  body.append(h('div', { class: 'tiles', testid: 'dashboard-tiles' }, TILES.map((t) => {
    const n = counts[t.key] ?? 0;
    return h('div', { class: `tile tile-${t.tone}${n > 0 ? ' tile-active' : ''}` },
      h('span', { class: 'tile-label' }, t.label),
      h('span', { class: 'tile-value', testid: `dashboard-count-${t.key.replace(/_/g, '-')}` }, String(n)),
      h('span', { class: 'tile-hint' }, t.hint));
  })));

  const blocked = d.blocked || [];
  body.append(section('Gesperrte Tätigkeiten', null,
    h('p', { class: 'muted' }, 'Diese Mitarbeitenden dürfen die Tätigkeit nicht ausüben, bis die Pflichtvorsorge stattgefunden hat (§ 4 Abs. 2 ArbMedVV).'),
    table([
      { label: 'Mitarbeiter/in', cell: (b) => employeeLink(b.employee?.id, employeeName(b.employee)) },
      { label: 'Pers.-Nr.', cell: (b) => b.employee?.personnel_no || '–', class: 'mono' },
      { label: 'Abteilung', cell: (b) => b.employee?.department || '–' },
      { label: 'Fehlende Pflichtvorsorge', cell: (b) => h('ul', { class: 'plain-list' }, (b.occasions || []).map((o) => h('li', {}, occasionLabel(o), o && o.due_on ? h('span', { class: 'sub' }, `fällig am ${fmtDate(o.due_on)}`) : null))) },
    ], blocked, {
      testid: 'dashboard-blocked-table',
      rowTestid: (b) => `dashboard-blocked-row-${b.employee?.id}`,
      empty: 'Keine Sperren. Alle Pflichtvorsorgen sind erfüllt.',
      caption: 'Gesperrte Tätigkeiten',
    })));

  body.append(section('Überfällig', null,
    obligationTable(d.overdue || [], 'dashboard-overdue', { empty: 'Nichts überfällig.', caption: 'Überfällige Vorsorge' })));
  if (Array.isArray(d.offered)) {
    body.append(section('Angeboten', null,
      h('p', { class: 'muted' }, 'Das Angebot ist gemacht. Die Pflicht zum Angebot ist für den aktuellen Termin erfüllt; die Vorsorge steht noch aus.'),
      obligationTable(d.offered, 'dashboard-offered', { empty: 'Keine offenen Angebote.', caption: 'Angebotene Vorsorge' })));
  }
  body.append(section('Bald fällig (60 Tage)', null,
    obligationTable(d.due_soon || [], 'dashboard-due-soon', { empty: 'In den nächsten 60 Tagen ist nichts fällig.', caption: 'Bald fällige Vorsorge' })));
}
