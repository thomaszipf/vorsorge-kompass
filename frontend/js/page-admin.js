import { h, table, pageHeader, section, loading, clear, fmtDate, kindBadge, toast, button, ROLE_LABEL } from './ui.js';
import { api, getOccasions } from './api.js';
import { openForm, confirmDialog } from './dialog.js';
import { legalHold } from './page-employee.js';
import { employeeLink } from './components.js';

export async function renderAdmin(container) {
  container.append(pageHeader('Verwaltung', 'Benutzer, Katalog der Vorsorgeanlässe, Aufbewahrung und Löschung.'));

  const usersBox = h('div', {}, loading());
  const retentionBox = h('div', {}, loading());
  const purgeResult = h('div', { testid: 'admin-purge-result', 'aria-live': 'polite', class: 'purge-result', hidden: true });
  const catalogBox = h('div', {}, loading());

  container.append(
    section('Benutzer', [button('Neuer Benutzer', { class: 'btn btn-primary', testid: 'admin-new-user', onclick: newUser })], usersBox),
    section('Aufbewahrung und Legal Hold', [
      button('Löschlauf simulieren', { testid: 'admin-purge-dry-run', onclick: () => purge(true) }),
      button('Abgelaufene endgültig löschen', { class: 'btn btn-danger', testid: 'admin-purge-run', onclick: () => purge(false) }),
    ],
    h('p', { class: 'muted small' }, 'Frist: 15 Jahre nach Austritt bzw. letztem Eintrag, länger je Anlass (krebserzeugende Stoffe 40 Jahre). Unter Legal Hold wird nie gelöscht. Das Prüfprotokoll wird nie gelöscht.'),
    purgeResult,
    retentionBox),
    section('Katalog der Vorsorgeanlässe', null, h('p', { class: 'muted small' }, 'Nur lesen. Änderungen am Katalog erfolgen als neue Katalogversion.'), catalogBox));

  let retention = [];

  async function loadUsers() {
    const r = await api.get('/users');
    clear(usersBox).append(table([
      { label: 'Benutzername', cell: (u) => h('code', {}, u.username) },
      { label: 'Name', cell: (u) => u.display_name || '–' },
      { label: 'Rolle', cell: (u) => ROLE_LABEL[u.role] || u.role },
      { label: 'Aktiv', cell: (u) => (u.active === false ? 'nein' : 'ja') },
    ], r.items || [], { testid: 'admin-users-table', rowTestid: (u) => `admin-user-row-${u.username}`, caption: 'Benutzer' }));
  }

  async function loadRetention() {
    const r = await api.get('/retention');
    retention = r.items || [];
    clear(retentionBox).append(table([
      { label: 'Mitarbeiter/in', cell: (x) => employeeLink(x.employee_id, x.name || x.employee_id) },
      { label: 'Aufbewahren bis', cell: (x) => x.retention_until ? fmtDate(x.retention_until) : h('span', { class: 'muted' }, 'unbefristet (aktiv)') },
      { label: 'Status', cell: (x) => h('span', { class: 'badges' },
        x.expired ? h('span', { class: 'badge badge-amber' }, 'Frist abgelaufen') : h('span', { class: 'badge badge-grey' }, 'in Frist'),
        x.legal_hold ? h('span', { class: 'badge badge-outline' }, 'Legal Hold') : null) },
      { label: 'Aktion', class: 'col-actions', cell: (x) => button(x.legal_hold ? 'Legal Hold aufheben' : 'Legal Hold setzen', {
        class: 'btn btn-sm', testid: `admin-legal-hold-${x.employee_id}`,
        onclick: () => legalHold({ id: x.employee_id, name: x.name, legal_hold: x.legal_hold }, { reload: () => loadRetention().catch(fail) }),
      }) },
    ], retention, {
      testid: 'admin-retention-table',
      rowTestid: (x) => `admin-retention-row-${x.employee_id}`,
      rowAttrs: (x) => ({ dataset: { expired: String(!!x.expired), legalHold: String(!!x.legal_hold) } }),
      empty: 'Keine Mitarbeitenden.',
      caption: 'Aufbewahrung',
    }));
  }

  async function loadCatalog() {
    const items = await getOccasions();
    clear(catalogBox).append(table([
      { label: 'Code', cell: (o) => h('code', { class: 'nowrap' }, o.code) },
      { label: 'Anlass', cell: (o) => o.title_de },
      { label: 'Art', cell: (o) => kindBadge(o.kind) },
      { label: 'Rechtsgrundlage', cell: (o) => o.legal_ref || '–' },
      { label: 'Erste / weitere Vorsorge', cell: (o) => `${o.first_before_start ? 'vor Beginn, ' : ''}${o.first_followup_months ?? '–'} / ${o.followup_months ?? '–'} Monate` },
      { label: 'Nachgehend', cell: (o) => (o.post_exposure_offer ? `ja, alle ${o.post_exposure_months ?? '–'} Monate` : 'nein') },
      { label: 'Aufbewahrung', cell: (o) => `${o.retention_years} Jahre` },
      { label: 'Version', cell: (o) => h('span', { class: 'nowrap' }, fmtDate(o.catalog_version)) },
    ], items, { testid: 'admin-catalog-table', rowTestid: (o) => `admin-catalog-row-${o.code}`, caption: 'Katalog' }));
  }

  function fail(err) { if (err.status !== 401) toast(err.message); }

  async function newUser() {
    const r = await openForm({
      prefix: 'user-form',
      title: 'Neuer Benutzer',
      submitLabel: 'Anlegen',
      fields: [
        { name: 'username', label: 'Benutzername', required: true },
        { name: 'display_name', label: 'Anzeigename', required: true },
        { name: 'role', label: 'Rolle', type: 'select', required: true, placeholder: 'Bitte wählen …',
          options: ['hr', 'physician', 'auditor', 'admin'].map((x) => ({ value: x, label: ROLE_LABEL[x] })) },
        { name: 'password', label: 'Passwort', type: 'password', required: true, autocomplete: 'new-password' },
      ],
      onSubmit: (v) => api.post('/users', v),
    });
    if (r) { toast('Benutzer angelegt.', 'success'); loadUsers().catch(fail); }
  }

  function nameOf(id) {
    const x = retention.find((e) => e.employee_id === id);
    return x?.name || id;
  }

  function showPurge(r, dry) {
    const purged = r.purged || [];
    const kept = r.kept_under_hold || [];
    purgeResult.hidden = false;
    purgeResult.dataset.dryRun = String(dry);
    purgeResult.dataset.purgedCount = String(purged.length);
    clear(purgeResult).append(
      h('h3', {}, dry ? 'Simulation – es wurde nichts gelöscht' : 'Löschlauf ausgeführt'),
      h('div', { class: 'purge-cols' },
        h('div', {},
          h('strong', {}, dry ? `Würde löschen (${purged.length})` : `Gelöscht (${purged.length})`),
          purged.length ? h('ul', { testid: 'admin-purge-purged' }, purged.map((id) => h('li', { dataset: { id } }, nameOf(id))))
            : h('p', { class: 'muted', testid: 'admin-purge-purged' }, 'keine')),
        h('div', {},
          h('strong', {}, `Behalten wegen Legal Hold (${kept.length})`),
          kept.length ? h('ul', { testid: 'admin-purge-kept' }, kept.map((id) => h('li', { dataset: { id } }, nameOf(id))))
            : h('p', { class: 'muted', testid: 'admin-purge-kept' }, 'keine'))));
  }

  async function purge(dry) {
    if (dry) {
      try { showPurge(await api.post('/retention/purge', { dry_run: true }), true); } catch (err) { fail(err); }
      return;
    }
    const expired = retention.filter((x) => x.expired && !x.legal_hold);
    const r = await confirmDialog({
      prefix: 'purge-confirm',
      title: 'Abgelaufene Daten endgültig löschen?',
      body: h('div', {},
        h('p', {}, `Gelöscht werden Stammdaten, Tätigkeiten, Angebote und Vorsorge-Einträge von ${expired.length} Mitarbeitenden mit abgelaufener Frist. Das lässt sich nicht rückgängig machen.`),
        expired.length ? h('ul', {}, expired.map((x) => h('li', {}, x.name || x.employee_id))) : null,
        h('p', { class: 'muted small' }, 'Der Löschlauf wird im Prüfprotokoll vermerkt (nur Personalnummer und Anzahl).')),
      confirmLabel: 'Endgültig löschen',
      danger: true,
      onConfirm: () => api.post('/retention/purge', { dry_run: false }),
    });
    if (r && r !== true) {
      showPurge(r, false);
      toast('Löschlauf ausgeführt.', 'success');
      loadRetention().catch(fail);
    }
  }

  await Promise.all([loadUsers(), loadRetention(), loadCatalog()]);
}
