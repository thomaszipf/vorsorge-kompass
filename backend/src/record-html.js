// Printable "Vorsorgekartei" (section 3 (4) ArbMedVV) as one self-contained German HTML page.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function deDate(d) {
  if (!d) return '–';
  const s = d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
  const [y, m, day] = s.split('-');
  return `${day}.${m}.${y}`;
}

function deDateTime(ts) {
  if (!ts) return '–';
  const d = ts instanceof Date ? ts : new Date(ts);
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(d);
}

const KIND_DE = { mandatory: 'Pflichtvorsorge', offer: 'Angebotsvorsorge', wish: 'Wunschvorsorge' };
const RESPONSE_DE = { pending: 'offen', accepted: 'angenommen', declined: 'abgelehnt' };
const STATUS_DE = {
  overdue: 'überfällig', due_soon: 'bald fällig', ok: 'in Ordnung', offered: 'angeboten', done: 'erledigt', ended: 'beendet',
};
const BASIS_DE = { start: 'Tätigkeitsbeginn', rule: 'Regel', physician: 'Arzt', post_exposure: 'nachgehend' };

function table(headers, rows, empty) {
  if (!rows.length) return `<p class="empty">${esc(empty)}</p>`;
  return `<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr${r.cls ? ` class="${r.cls}"` : ''}>${r.cells.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')
  }</tbody></table>`;
}

export function renderRecordHtml(rec) {
  const e = rec.employee;
  const name = `${e.first_name} ${e.last_name}`;
  const checkById = new Map(rec.checks.map((c) => [c.id, c]));
  const voidNote = (r) => (r.voided ? `storniert: ${esc(r.void_reason)}` : null);

  const exposures = table(
    ['Anlass', 'Art', 'Beginn', 'Ende', 'Notiz', 'Hinweis'],
    rec.exposures.map((x) => ({
      cls: x.superseded_by || x.voided ? 'superseded' : '',
      cells: [esc(x.occasion_title), esc(KIND_DE[x.kind] ?? x.kind), deDate(x.start_date), deDate(x.end_date), esc(x.note ?? ''),
        [x.superseded_by ? 'ersetzt durch spätere Korrektur' : null,
          x.supersedes_id ? `Korrektur: ${esc(x.correction_reason)}` : null,
          x.ended_by_exit ? 'beendet durch Austritt' : null, voidNote(x)].filter(Boolean).join('; ')],
    })),
    'Keine Tätigkeiten erfasst.',
  );

  const checks = table(
    ['Datum', 'Anlass', 'Ärztin / Arzt', 'Bescheinigung', 'Nächster Termin', 'Hinweis'],
    rec.checks.map((c) => {
      const notes = [];
      if (c.superseded_by) notes.push('ersetzt durch spätere Korrektur');
      if (c.voided) notes.push(voidNote(c));
      if (c.supersedes_id) {
        const prev = checkById.get(c.supersedes_id);
        notes.push(`Korrektur des Eintrags vom ${deDate(prev?.performed_on)}: ${esc(c.correction_reason)}`);
      }
      return {
        cls: c.superseded_by || c.voided ? 'superseded' : '',
        cells: [deDate(c.performed_on), esc(c.occasion_title), esc(c.physician_name),
          c.certificate_issued ? 'ausgestellt' : 'nicht ausgestellt', deDate(c.next_due_on), notes.join('; ')],
      };
    }),
    'Keine Vorsorge erfasst.',
  );

  const offers = table(
    ['Angeboten am', 'Anlass', 'Antwort', 'Antwort am', 'Hinweis'],
    rec.offers.map((o) => ({
      cls: o.voided ? 'superseded' : o.latest ? '' : 'history',
      cells: [deDate(o.offered_on), esc(o.occasion_title), esc(RESPONSE_DE[o.response] ?? o.response), deDate(o.responded_on),
        [o.supersedes_id ? `Korrektur: ${esc(o.correction_reason)}` : null, voidNote(o)].filter(Boolean).join('; ')],
    })),
    'Keine Angebote erfasst.',
  );

  const obligations = table(
    ['Anlass', 'Art', 'Letzte Vorsorge', 'Fällig am', 'Grundlage', 'Status'],
    (rec.obligations ?? []).map((o) => ({
      cells: [esc(o.occasion_title), esc(KIND_DE[o.kind] ?? o.kind) + (o.post_exposure ? ' (nachgehend)' : ''),
        deDate(o.last_check_on), deDate(o.due_on), esc(BASIS_DE[o.due_basis] ?? '–'), esc(STATUS_DE[o.status] ?? o.status) + (o.blocking ? ' – gesperrt' : '')],
    })),
    'Keine Vorsorgeanlässe.',
  );

  const audit = table(
    ['Nr.', 'Zeitpunkt', 'Aktion', 'Benutzer', 'Hash'],
    rec.audit.map((a) => ({
      cells: [String(a.seq), deDateTime(a.at), `<code>${esc(a.action)}</code>`, esc(a.actor_username ?? 'System'),
        `<code>${esc(a.hash.slice(0, 16))}…</code>`],
    })),
    'Keine Protokolleinträge.',
  );

  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vorsorgekartei ${esc(name)} (${esc(e.personnel_no)})</title>
<style>
  :root { --ink: #1f2933; --muted: #5f6b7a; --line: #d5dbe3; --accent: #1d5f8a; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.45 system-ui, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink); background: #fff; margin: 0; padding: 24px; }
  main { max-width: 960px; margin: 0 auto; }
  header { border-bottom: 3px solid var(--accent); padding-bottom: 8px; margin-bottom: 16px; }
  h1 { font-size: 20pt; margin: 0; }
  .sub { color: var(--muted); margin: 4px 0 0; }
  h2 { font-size: 13pt; margin: 22px 0 6px; color: var(--accent); break-after: avoid; }
  dl { display: grid; grid-template-columns: max-content 1fr max-content 1fr; gap: 4px 16px; margin: 0; }
  dt { color: var(--muted); }
  dd { margin: 0; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { background: #f1f4f8; }
  tr { break-inside: avoid; }
  tr.superseded td { color: var(--muted); text-decoration: line-through; }
  tr.superseded td:last-child { text-decoration: none; }
  tr.history td { color: var(--muted); }
  code { font: 9pt ui-monospace, Menlo, Consolas, monospace; }
  .empty { color: var(--muted); font-style: italic; }
  .note { margin-top: 24px; font-size: 9pt; color: var(--muted); border-top: 1px solid var(--line); padding-top: 8px; }
  .hold { display: inline-block; padding: 1px 8px; border: 1px solid #b42318; color: #b42318; border-radius: 4px; font-weight: 600; }
  .print { float: right; }
  @media print {
    @page { size: A4; margin: 15mm; }
    body { padding: 0; font-size: 10pt; }
    .print { display: none; }
    th { background: none; }
  }
</style>
</head>
<body>
<main>
<header>
  <button class="print" type="button" onclick="window.print()">Drucken</button>
  <h1>Vorsorgekartei</h1>
  <p class="sub">nach § 3 Abs. 4 ArbMedVV · erstellt am ${deDate(rec.generated_on)}</p>
</header>

<h2>Person</h2>
<dl>
  <dt>Name</dt><dd>${esc(name)}</dd>
  <dt>Personalnummer</dt><dd>${esc(e.personnel_no)}</dd>
  <dt>Geburtsdatum</dt><dd>${deDate(e.birth_date)}</dd>
  <dt>Abteilung</dt><dd>${esc(e.department)}</dd>
  <dt>Eintritt</dt><dd>${deDate(e.entry_date)}</dd>
  <dt>Austritt</dt><dd>${deDate(e.exit_date)}</dd>
  <dt>Aufbewahrung bis</dt><dd>${rec.retention_until ? deDate(rec.retention_until) : 'solange beschäftigt'}</dd>
  <dt>Aufbewahrungssperre</dt><dd>${e.legal_hold ? '<span class="hold">aktiv</span>' : 'nein'}</dd>
</dl>

<h2>Tätigkeiten und Anlässe</h2>
${exposures}

<h2>Aktueller Stand</h2>
${obligations}

<h2>Durchgeführte Vorsorge (Bescheinigungen)</h2>
${checks}

<h2>Angebote</h2>
${offers}

<h2>Protokoll (Auszug der Hash-Kette)</h2>
${audit}

<p class="note">Die Kartei enthält nur Anlass, Datum, Art der Vorsorge, die Bescheinigung über die Teilnahme und den nächsten Termin
(§ 6 Abs. 3 ArbMedVV). Befunde und Diagnosen liegen ausschließlich bei der Ärztin oder dem Arzt. Korrekturen ersetzen
frühere Einträge nicht, sondern verweisen auf sie; alle Änderungen sind in einer Hash-Kette protokolliert.</p>
</main>
</body>
</html>`;
}
