// Dev aid only: serves ../ statically and fakes /api per docs/SPEC.md §5, in memory.
// Usage: node frontend/dev/mock-server.mjs [port]   (default 21199)
// Extra dev route: POST /dev/tamper  -> changes one audit row so /api/audit/verify fails.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 21199);

// ---------- dates ----------
const iso = (d) => d.toISOString().slice(0, 10);
const TODAY = iso(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const addMonths = (s, n) => {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return iso(t);
};
const off = (n) => (n === null || n === undefined ? null : addDays(TODAY, n));

// ---------- data ----------
const users = [
  { id: randomUUID(), username: 'admin', display_name: 'Ada Admin', role: 'admin', active: true },
  { id: randomUUID(), username: 'hr', display_name: 'Petra Personal', role: 'hr', active: true },
  { id: randomUUID(), username: 'doc', display_name: 'Dr. Anna Arbeitsmed', role: 'physician', active: true },
  { id: randomUUID(), username: 'audit', display_name: 'Udo Prüfer', role: 'auditor', active: true },
];
const passwords = new Map(users.map((u) => [u.username, 'demo1234!']));

const occ = (code, title_de, kind, legal_ref, o = {}) => ({
  id: randomUUID(), code, catalog_version: '2026-12-02', title_de, kind, legal_ref,
  first_before_start: kind === 'mandatory', first_followup_months: 12, followup_months: 36,
  post_exposure_offer: false, post_exposure_months: null, retention_years: 15, source: 'arbmedvv; amr-2-1', active: true, ...o,
});
const occasions = [
  occ('noise-85', 'Lärm ≥ 85 dB(A)', 'mandatory', 'ArbMedVV Anhang Teil 3 Abs. 1 Nr. 3'),
  occ('noise-80', 'Lärm ≥ 80 dB(A)', 'offer', 'ArbMedVV Anhang Teil 3 Abs. 2 Nr. 2'),
  occ('display-work', 'Tätigkeiten an Bildschirmgeräten', 'offer', 'ArbMedVV Anhang Teil 4 Abs. 2 Nr. 1', { first_before_start: false }),
  occ('respiratory-gr2', 'Atemschutzgeräte Gruppe 2', 'offer', 'ArbMedVV Anhang Teil 4 Abs. 2 Nr. 2'),
  occ('respiratory-gr3', 'Atemschutzgeräte Gruppe 3', 'mandatory', 'ArbMedVV Anhang Teil 4 Abs. 1 Nr. 1'),
  occ('wet-work-4h', 'Feuchtarbeit > 4 h täglich', 'mandatory', 'ArbMedVV Anhang Teil 1 Abs. 1 Nr. 2 a'),
  occ('carcinogen-k1', 'Krebserzeugende Stoffe Kat. 1A/1B', 'mandatory', 'ArbMedVV Anhang Teil 1 Abs. 1 Nr. 1', { retention_years: 40, post_exposure_offer: true, post_exposure_months: 60 }),
  occ('bio-agents-wish', 'Wunschvorsorge (§ 5a ArbMedVV)', 'wish', 'ArbMedVV § 5a', { first_before_start: false }),
];
const occBy = (code) => occasions.find((o) => o.code === code);

const employees = [];
const exposures = [];
const offers = [];
const checks = [];
const audit = [];

function seedEmp(no, first, last, dept, entryOff, extra = {}) {
  const e = { id: randomUUID(), personnel_no: no, first_name: first, last_name: last, birth_date: '1985-03-02', department: dept,
    entry_date: off(entryOff), exit_date: off(extra.exit ?? null), legal_hold: !!extra.hold, created_at: new Date().toISOString() };
  employees.push(e);
  for (const [code, s, en] of extra.exp || []) exposures.push({ id: randomUUID(), employee_id: e.id, occasion_id: occBy(code).id, occasion_code: code, start_date: off(s), end_date: off(en ?? null), note: '' });
  for (const [code, p, nd] of extra.chk || []) checks.push({ id: randomUUID(), employee_id: e.id, occasion_id: occBy(code).id, occasion_code: code, performed_on: off(p), physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true, next_due_on: off(nd ?? null), supersedes_id: null, correction_reason: null, recorded_by: users[2].id, created_at: new Date(Date.now() - 1e9).toISOString() });
  for (const [code, o, resp, r] of extra.off || []) {
    offers.push({ id: randomUUID(), employee_id: e.id, occasion_id: occBy(code).id, occasion_code: code, offered_on: off(o), response: 'pending', responded_on: null, created_at: new Date(Date.now() - 2e9).toISOString() });
    if (resp) offers.push({ id: randomUUID(), employee_id: e.id, occasion_id: occBy(code).id, occasion_code: code, offered_on: off(o), response: resp, responded_on: off(r), created_at: new Date(Date.now() - 1e9).toISOString() });
  }
  return e;
}
seedEmp('P-1001', 'Max', 'Mustermann', 'Produktion', -2000, { exp: [['noise-85', -2000]], chk: [['noise-85', -1500]] });
seedEmp('P-1002', 'Erika', 'Beispiel', 'Verwaltung', -900, { exp: [['display-work', -900]], off: [['display-work', -400, 'declined', -395]] });
seedEmp('P-1003', 'Jonas', 'Neumann', 'Produktion', -3, { exp: [['noise-85', -3], ['respiratory-gr3', -3]] });
seedEmp('P-1004', 'Fatma', 'Yılmaz', 'Labor', -3000, { exit: -100, exp: [['carcinogen-k1', -3000, -100]], chk: [['carcinogen-k1', -400]] });
seedEmp('P-1005', 'Klaus', 'Altmann', 'Lager', -9000, { exit: -16 * 365, exp: [['noise-80', -9000, -16 * 365]] });
seedEmp('P-1006', 'Sabine', 'Hold', 'Labor', -9000, { exit: -16 * 365, hold: true, exp: [['wet-work-4h', -9000, -16 * 365]] });
seedEmp('P-1007', 'Lena', 'Kurz', 'Reinigung', -350, { exp: [['wet-work-4h', -350]], chk: [['wet-work-4h', -340]] });

// ---------- audit chain ----------
const canon = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v)
  : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
    : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
function hashRow(r) {
  return createHash('sha256').update(r.prev_hash + canon({ seq: r.seq, at: r.at, actor_id: r.actor_id, action: r.action, entity: r.entity, entity_id: r.entity_id, payload: r.payload })).digest('hex');
}
function log(actor, action, entity, entity_id, payload) {
  const prev = audit.at(-1);
  const r = { seq: audit.length + 1, at: new Date().toISOString(), actor_id: actor?.id ?? null, action, entity, entity_id, payload, prev_hash: prev ? prev.hash : '0'.repeat(64) };
  r.hash = hashRow(r);
  audit.push(r);
}
for (const e of employees) log(users[0], 'employee.create', 'employee', e.id, { personnel_no: e.personnel_no });

// ---------- rules (simplified spec §3) ----------
function obligationsOf(e) {
  const out = [];
  const byOcc = new Map();
  for (const x of exposures.filter((x) => x.employee_id === e.id)) {
    if (!byOcc.has(x.occasion_code)) byOcc.set(x.occasion_code, []);
    byOcc.get(x.occasion_code).push(x);
  }
  for (const [code, xs] of byOcc) {
    const o = occBy(code);
    const start = xs.map((x) => x.start_date).sort()[0];
    const ended = xs.every((x) => x.end_date);
    const endDate = ended ? xs.map((x) => x.end_date).sort().at(-1) : null;
    const superseded = new Set(checks.filter((c) => c.supersedes_id).map((c) => c.supersedes_id));
    const valid = checks.filter((c) => c.employee_id === e.id && c.occasion_code === code && !superseded.has(c.id)).sort((a, b) => a.performed_on.localeCompare(b.performed_on));
    const last = valid.at(-1);
    let due;
    if (!last) due = o.first_before_start ? start : addMonths(start, o.first_followup_months);
    else due = last.next_due_on || addMonths(last.performed_on, valid.length === 1 ? o.first_followup_months : o.followup_months);
    let status;
    if (ended && o.post_exposure_offer) due = addMonths(endDate, o.post_exposure_months);
    if (ended && !o.post_exposure_offer) status = 'ended';
    else status = due < TODAY ? 'overdue' : due <= addDays(TODAY, 60) ? 'due_soon' : 'ok';
    const blocking = o.kind === 'mandatory' && !ended && (status === 'overdue' || (!last && TODAY >= start));
    const offs = offers.filter((f) => f.employee_id === e.id && f.occasion_code === code).sort((a, b) => (a.offered_on + a.created_at).localeCompare(b.offered_on + b.created_at));
    const lo = offs.at(-1);
    out.push({ employee_id: e.id, employee_name: `${e.last_name}, ${e.first_name}`, personnel_no: e.personnel_no, occasion_code: code, occasion_title: o.title_de,
      kind: o.kind, legal_ref: o.legal_ref, last_check_on: last?.performed_on ?? null, due_on: due, status, blocking,
      offer_state: lo ? { offered_on: lo.offered_on, response: lo.response, responded_on: lo.responded_on } : null });
  }
  return out;
}
function summary(e) {
  const obs = obligationsOf(e);
  const open = obs.filter((o) => o.status !== 'ended').sort((a, b) => a.due_on.localeCompare(b.due_on));
  const rank = { overdue: 0, due_soon: 1, ok: 2, ended: 3 };
  const worst = obs.map((o) => o.status).sort((a, b) => rank[a] - rank[b])[0] ?? null;
  return { ...e, next_due_on: open[0]?.due_on ?? null, status: worst, blocked: obs.some((o) => o.blocking) };
}
function retentionOf(e) {
  const dates = [e.exit_date, ...checks.filter((c) => c.employee_id === e.id).map((c) => c.performed_on), ...offers.filter((f) => f.employee_id === e.id).map((f) => f.offered_on)].filter(Boolean).sort();
  const years = Math.max(15, ...exposures.filter((x) => x.employee_id === e.id).map((x) => occBy(x.occasion_code).retention_years));
  const until = e.exit_date ? addMonths(dates.at(-1), years * 12) : null;
  return { employee_id: e.id, name: `${e.last_name}, ${e.first_name}`, retention_until: until, legal_hold: e.legal_hold, expired: !!until && until < TODAY };
}

// ---------- http ----------
const sessions = new Map();
const ROLES = {
  'POST /employees': ['hr', 'admin'], 'PATCH /employees/:id': ['hr', 'admin'], 'POST /employees/:id/exposures': ['hr', 'admin'],
  'POST /exposures/:id/end': ['hr', 'admin'], 'POST /employees/:id/offers': ['hr', 'admin'], 'POST /offers/:id/response': ['hr', 'physician', 'admin'],
  'POST /employees/:id/checks': ['physician'], 'POST /checks/:id/correct': ['physician'], 'GET /employees/:id/record': ['hr', 'auditor', 'admin'],
  'GET /audit': ['auditor', 'admin'], 'GET /audit/verify': ['auditor', 'admin'], 'GET /retention': ['admin', 'auditor'],
  'POST /employees/:id/legal-hold': ['admin'], 'POST /retention/purge': ['admin'], 'GET /users': ['admin'], 'POST /users': ['admin'],
};
class HttpErr extends Error { constructor(s, c, m) { super(m); this.s = s; this.c = c; } }
const bad = (m) => new HttpErr(400, 'bad_request', m);
const notFound = () => new HttpErr(404, 'not_found', 'Der Eintrag wurde nicht gefunden.');

async function handleApi(req, res, url) {
  const sid = /(?:^|;\s*)ohs_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
  const user = sessions.get(sid) || null;
  let body = {};
  if (req.method !== 'GET') {
    const chunks = []; for await (const c of req) chunks.push(c);
    if (chunks.length) try { body = JSON.parse(Buffer.concat(chunks)); } catch { throw bad('Ungültiges JSON.'); }
  }
  const p = url.pathname.replace(/^\/api/, '');
  const pat = p.replace(/\/[0-9a-f-]{36}/g, '/:id');
  const key = `${req.method} ${pat}`;
  const q = url.searchParams;
  const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  const ids = [...p.matchAll(/[0-9a-f-]{36}/g)].map((m) => m[0]);

  if (key === 'GET /health') return send(200, { ok: true, db: true });
  if (key === 'POST /login') {
    const u = users.find((x) => x.username === body.username);
    if (!u || passwords.get(u.username) !== body.password) throw new HttpErr(401, 'invalid_credentials', 'Benutzername oder Passwort ist falsch.');
    const s = randomUUID(); sessions.set(s, u);
    return send(200, { user: pub(u) }, { 'Set-Cookie': `ohs_session=${s}; HttpOnly; SameSite=Strict; Path=/` });
  }
  if (!user) throw new HttpErr(401, 'unauthorized', 'Bitte melden Sie sich an.');
  if (ROLES[key] && !ROLES[key].includes(user.role)) throw new HttpErr(403, 'forbidden', 'Für diese Aktion fehlt Ihnen die Berechtigung.');
  const emp = () => employees.find((e) => e.id === ids[0]) || (() => { throw notFound(); })();

  switch (key) {
    case 'POST /logout': sessions.delete(sid); res.writeHead(204, { 'Set-Cookie': 'ohs_session=; Max-Age=0; Path=/' }); return res.end();
    case 'GET /me': return send(200, { user: pub(user) });
    case 'GET /occasions': return send(200, { items: occasions });
    case 'GET /dashboard': {
      const obs = employees.flatMap(obligationsOf);
      const blocked = employees.map((e) => ({ employee: e, occasions: obligationsOf(e).filter((o) => o.blocking).map((o) => ({ code: o.occasion_code, title_de: o.occasion_title, due_on: o.due_on })) })).filter((b) => b.occasions.length);
      return send(200, { counts: { employees: employees.length, overdue: obs.filter((o) => o.status === 'overdue').length, due_soon: obs.filter((o) => o.status === 'due_soon').length, blocked: blocked.length, offers_pending: offers.filter((f) => f.response === 'pending' && !offers.some((g) => g !== f && g.occasion_code === f.occasion_code && g.employee_id === f.employee_id && g.offered_on === f.offered_on && g.response !== 'pending')).length },
        overdue: obs.filter((o) => o.status === 'overdue'), due_soon: obs.filter((o) => o.status === 'due_soon'), blocked });
    }
    case 'GET /employees': {
      const s = (q.get('q') || '').toLowerCase();
      return send(200, { items: employees.filter((e) => !s || `${e.first_name} ${e.last_name} ${e.personnel_no} ${e.department}`.toLowerCase().includes(s)).map(summary) });
    }
    case 'POST /employees': {
      for (const f of ['personnel_no', 'first_name', 'last_name', 'department', 'entry_date']) if (!body[f]) throw bad(`Feld ${f} fehlt.`);
      if (employees.some((e) => e.personnel_no === body.personnel_no)) throw new HttpErr(409, 'conflict', 'Diese Personalnummer ist schon vergeben.');
      const e = { id: randomUUID(), birth_date: null, exit_date: null, legal_hold: false, ...body, created_at: new Date().toISOString() };
      employees.push(e); log(user, 'employee.create', 'employee', e.id, body);
      return send(201, e);
    }
    case 'GET /employees/:id': {
      const e = emp();
      return send(200, { employee: e, exposures: exposures.filter((x) => x.employee_id === e.id), obligations: obligationsOf(e), checks: checks.filter((c) => c.employee_id === e.id), offers: offers.filter((f) => f.employee_id === e.id) });
    }
    case 'PATCH /employees/:id': { const e = emp(); const old = { ...e }; if ('exit_date' in body) e.exit_date = body.exit_date; if (body.department) e.department = body.department; log(user, 'employee.update', 'employee', e.id, { old, new: body }); return send(200, e); }
    case 'POST /employees/:id/exposures': {
      const e = emp(); const o = occBy(body.occasion_code); if (!o) throw bad('Unbekannter Anlass.'); if (!body.start_date) throw bad('Beginn fehlt.');
      const x = { id: randomUUID(), employee_id: e.id, occasion_id: o.id, occasion_code: o.code, start_date: body.start_date, end_date: null, note: body.note || '' };
      exposures.push(x); log(user, 'exposure.create', 'exposure', x.id, body); return send(201, x);
    }
    case 'POST /exposures/:id/end': { const x = exposures.find((y) => y.id === ids[0]); if (!x) throw notFound(); x.end_date = body.end_date; log(user, 'exposure.end', 'exposure', x.id, body); return send(200, x); }
    case 'POST /employees/:id/offers': {
      const e = emp(); const o = occBy(body.occasion_code); if (!o) throw bad('Unbekannter Anlass.');
      const f = { id: randomUUID(), employee_id: e.id, occasion_id: o.id, occasion_code: o.code, offered_on: body.offered_on, response: 'pending', responded_on: null, created_at: new Date().toISOString() };
      offers.push(f); log(user, 'offer.create', 'offer', f.id, body); return send(201, f);
    }
    case 'POST /offers/:id/response': {
      const f0 = offers.find((f) => f.id === ids[0]); if (!f0) throw notFound();
      const f = { ...f0, id: randomUUID(), response: body.response, responded_on: body.responded_on, created_at: new Date().toISOString() };
      offers.push(f); log(user, 'offer.response', 'offer', f.id, body); return send(201, f);
    }
    case 'POST /employees/:id/checks':
    case 'POST /checks/:id/correct': {
      const correcting = key.startsWith('POST /checks');
      const old = correcting ? checks.find((c) => c.id === ids[0]) : null;
      if (correcting && !old) throw notFound();
      const e = correcting ? employees.find((x) => x.id === old.employee_id) : emp();
      if (body.performed_on > TODAY) throw bad('Das Datum der Vorsorge darf nicht in der Zukunft liegen.');
      if (correcting && !body.correction_reason) throw bad('Bitte geben Sie einen Grund für die Korrektur an.');
      if (!exposures.some((x) => x.employee_id === e.id && x.occasion_code === body.occasion_code)) throw new HttpErr(409, 'no_exposure', 'Für diesen Anlass ist keine Tätigkeit erfasst.');
      const c = { id: randomUUID(), employee_id: e.id, occasion_id: occBy(body.occasion_code).id, occasion_code: body.occasion_code, performed_on: body.performed_on, physician_name: body.physician_name, certificate_issued: !!body.certificate_issued, next_due_on: body.next_due_on || null, supersedes_id: old?.id ?? null, correction_reason: body.correction_reason || null, recorded_by: user.id, created_at: new Date().toISOString() };
      checks.push(c); log(user, correcting ? 'check.correct' : 'check.create', 'check', c.id, body); return send(201, c);
    }
    case 'GET /plan': {
      const from = q.get('from') || '0000-01-01', to = q.get('to') || addDays(TODAY, 365);
      return send(200, { items: employees.flatMap(obligationsOf).filter((o) => o.due_on <= to && (o.due_on >= from || o.status === 'overdue')).sort((a, b) => a.due_on.localeCompare(b.due_on)) });
    }
    case 'GET /employees/:id/record': {
      const e = emp();
      if (q.get('format') === 'html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset="utf-8"><title>Vorsorgekartei</title><h1>Vorsorgekartei ${e.last_name}, ${e.first_name}</h1><p>(Mock)</p>`); }
      return send(200, { employee: e });
    }
    case 'GET /audit': {
      const id = q.get('entity_id'); const lim = Number(q.get('limit') || 200);
      return send(200, { items: audit.filter((r) => !id || r.entity_id === id).slice(-lim).reverse() });
    }
    case 'GET /audit/verify': {
      let prev = '0'.repeat(64), bad2 = null;
      for (const r of audit) { if (r.prev_hash !== prev || hashRow(r) !== r.hash) { bad2 = r.seq; break; } prev = r.hash; }
      return send(200, { ok: bad2 === null, rows: audit.length, first_bad_seq: bad2 });
    }
    case 'GET /retention': return send(200, { items: employees.map(retentionOf) });
    case 'POST /employees/:id/legal-hold': { const e = emp(); if (!body.reason) throw bad('Bitte geben Sie eine Begründung an.'); e.legal_hold = !!body.legal_hold; log(user, 'employee.legal_hold', 'employee', e.id, body); return send(200, e); }
    case 'POST /retention/purge': {
      const r = employees.map(retentionOf).filter((x) => x.expired);
      const purged = r.filter((x) => !x.legal_hold).map((x) => x.employee_id), kept = r.filter((x) => x.legal_hold).map((x) => x.employee_id);
      if (!body.dry_run) {
        for (const id of purged) { const i = employees.findIndex((e) => e.id === id); const no = employees[i].personnel_no; employees.splice(i, 1); log(user, 'retention.purge', 'employee', id, { personnel_no: no }); }
      }
      return send(200, { purged, kept_under_hold: kept });
    }
    case 'GET /users': return send(200, { items: users.map(pub) });
    case 'POST /users': {
      if (users.some((u) => u.username === body.username)) throw new HttpErr(409, 'conflict', 'Benutzername ist schon vergeben.');
      const u = { id: randomUUID(), username: body.username, display_name: body.display_name, role: body.role, active: true };
      users.push(u); passwords.set(u.username, body.password); log(user, 'user.create', 'user', u.id, { username: u.username, role: u.role }); return send(201, pub(u));
    }
  }
  throw notFound();
}
const pub = (u) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role, active: u.active });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/dev/tamper' && req.method === 'POST') { if (audit[2]) audit[2].payload = { tampered: true }; res.writeHead(204); return res.end(); }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT) || rel.startsWith('dev/')) throw notFound();
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (err) {
    const s = err.s || (err.code === 'ENOENT' ? 404 : 500);
    res.writeHead(s, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.c || 'error', message: err.s ? err.message : s === 404 ? 'Nicht gefunden.' : 'Interner Fehler.' }));
    if (s === 500) console.error(err);
  }
}).listen(PORT, '127.0.0.1', () => console.log(`mock on http://127.0.0.1:${PORT}`));
