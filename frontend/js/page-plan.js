import { h, pageHeader, section, loading, clear, STATUS_LABEL, KIND_LABEL } from './ui.js';
import { api } from './api.js';
import { obligationTable } from './components.js';

export async function renderPlan(container) {
  container.append(pageHeader('Planung', 'Fällige Vorsorge der nächsten 12 Monate, sortiert nach Datum. Überfälliges steht oben.'));

  const status = h('select', { id: 'plan-filter-status', testid: 'plan-filter-status' },
    h('option', { value: '' }, 'Alle'),
    h('option', { value: 'blocked' }, 'gesperrt'),
    ['overdue', 'due_soon', 'offered', 'ok', 'done', 'ended'].map((s) => h('option', { value: s }, STATUS_LABEL[s])));
  const kind = h('select', { id: 'plan-filter-kind', testid: 'plan-filter-kind' },
    h('option', { value: '' }, 'Alle'),
    ['mandatory', 'offer', 'wish'].map((k) => h('option', { value: k }, KIND_LABEL[k])));
  const from = h('input', { type: 'date', id: 'plan-from', testid: 'plan-from' });
  const to = h('input', { type: 'date', id: 'plan-to', testid: 'plan-to' });
  const count = h('p', { class: 'muted small', testid: 'plan-count', 'aria-live': 'polite' });
  const listBox = h('div', {}, loading());

  container.append(section('Termine', null,
    h('div', { class: 'toolbar' },
      h('div', { class: 'field field-inline' }, h('label', { for: 'plan-filter-status' }, 'Status'), status),
      h('div', { class: 'field field-inline' }, h('label', { for: 'plan-filter-kind' }, 'Art'), kind),
      h('div', { class: 'field field-inline' }, h('label', { for: 'plan-from' }, 'Von'), from),
      h('div', { class: 'field field-inline' }, h('label', { for: 'plan-to' }, 'Bis'), to)),
    count,
    listBox));

  let items = [];
  function draw() {
    const shown = items.filter((o) =>
      (!kind.value || o.kind === kind.value) &&
      (!status.value || (status.value === 'blocked' ? o.blocking : o.status === status.value)));
    count.textContent = `${shown.length} von ${items.length} Terminen`;
    clear(listBox).append(obligationTable(shown, 'plan', { empty: 'Keine Termine für diese Auswahl.', caption: 'Planung' }));
  }
  let seq = 0;
  async function load() {
    const my = ++seq;
    try {
      const r = await api.get('/plan', { from: from.value, to: to.value });
      if (my !== seq) return;
      items = r.items || [];
      draw();
    } catch (err) {
      if (my !== seq || err.status === 401) return;
      clear(listBox).append(h('div', { class: 'inline-error', role: 'alert' }, err.message));
    }
  }
  status.addEventListener('change', draw);
  kind.addEventListener('change', draw);
  from.addEventListener('change', load);
  to.addEventListener('change', load);
  await load();
}
