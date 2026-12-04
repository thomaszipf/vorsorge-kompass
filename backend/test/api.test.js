import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { api, createEmployee, loginAll, setup, TODAY } from './helpers.js';

describe('API endpoints', () => {
  let ctx; let hr; let doc; let admin; let audit;
  before(async () => {
    ctx = await setup('api');
    const c = await loginAll(ctx.app);
    hr = api(ctx.app, c.hr);
    doc = api(ctx.app, c.doc);
    admin = api(ctx.app, c.admin);
    audit = api(ctx.app, c.audit);
  });
  after(() => ctx.close());

  const checkBody = (over = {}) => ({
    occasion_code: 'noise-85', performed_on: TODAY, physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true, ...over,
  });

  describe('occasions', () => {
    test('GET /api/occasions lists the catalog', async () => {
      const res = await hr('GET', '/api/occasions');
      assert.equal(res.status, 200);
      assert.equal(res.body.items.length, 5);
      const noise = res.body.items.find((o) => o.code === 'noise-85');
      assert.equal(noise.kind, 'mandatory');
      assert.equal(noise.first_followup_months, 12);
      assert.equal(noise.legal_ref, 'ArbMedVV Anhang Teil 3 Abs. 1 Nr. 3');
      assert.ok(noise.source);
    });
  });

  describe('employees', () => {
    test('POST creates (201) and writes an audit row', async () => {
      const res = await hr('POST', '/api/employees', {
        personnel_no: 'E-1', first_name: 'Erika', last_name: 'Neu', birth_date: '1990-04-01', department: 'Lager', entry_date: '2026-11-01',
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.personnel_no, 'E-1');
      assert.equal(res.body.legal_hold, false);
      assert.equal(res.body.exit_date, null);
      const a = await audit('GET', `/api/audit?entity_id=${res.body.id}`);
      assert.equal(a.body.items[0].action, 'employee.create');
      const p = a.body.items[0].payload;
      assert.equal(p.personnel_no, 'E-1');
      assert.equal(p.employee_id, res.body.id);
      assert.deepEqual(p.master_data_set, ['first_name', 'last_name', 'birth_date']);
      assert.doesNotMatch(JSON.stringify(p), /Erika|Neu"|1990-04-01/);
    });
    test('duplicate personnel_no gives 409', async () => {
      const res = await hr('POST', '/api/employees', { personnel_no: 'E-1', first_name: 'A', last_name: 'B', department: 'X', entry_date: '2026-01-01' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'duplicate_personnel_no');
      assert.match(res.body.message, /Personalnummer/);
    });
    test('missing fields and bad dates give 400', async () => {
      for (const body of [
        { first_name: 'A', last_name: 'B', department: 'X', entry_date: '2026-01-01' },
        { personnel_no: 'E-9', first_name: 'A', last_name: 'B', department: 'X', entry_date: '2026-02-30' },
        { personnel_no: 'E-9', first_name: 'A', last_name: 'B', department: 'X', entry_date: '01.02.2026' },
        { personnel_no: 'E-9', first_name: '', last_name: 'B', department: 'X', entry_date: '2026-01-01' },
      ]) {
        const res = await hr('POST', '/api/employees', body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(res.body.error, 'validation_error');
      }
    });
    test('invalid JSON gives 400', async () => {
      const res = await ctx.app.inject({
        method: 'POST', url: '/api/employees', payload: '{bad', headers: { 'content-type': 'application/json', cookie: (await loginAll(ctx.app)).hr },
      });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, 'invalid_json');
    });
    test('GET /api/employees lists with next_due_on, status, blocked and filters by q', async () => {
      await createEmployee(hr, { personnel_no: 'Q-77', last_name: 'Quaste' });
      const res = await hr('GET', '/api/employees?q=quast');
      assert.equal(res.status, 200);
      assert.equal(res.body.items.length, 1);
      const e = res.body.items[0];
      assert.equal(e.personnel_no, 'Q-77');
      assert.equal(e.next_due_on, null);
      assert.equal(e.status, 'ok');
      assert.equal(e.blocked, false);
      assert.ok((await hr('GET', '/api/employees')).body.items.length >= 2);
    });
    test('GET /api/employees/:id: 404 for unknown and malformed ids', async () => {
      assert.equal((await hr('GET', '/api/employees/00000000-0000-4000-8000-000000000000')).status, 404);
      const res = await hr('GET', '/api/employees/not-a-uuid');
      assert.equal(res.status, 404);
      assert.equal(res.body.error, 'not_found');
    });
    test('PATCH changes department and logs old and new', async () => {
      const e = await createEmployee(hr, { department: 'Alt' });
      const res = await hr('PATCH', `/api/employees/${e.id}`, { department: 'Neu' });
      assert.equal(res.status, 200);
      assert.equal(res.body.department, 'Neu');
      const a = await audit('GET', `/api/audit?entity_id=${e.id}`);
      const row = a.body.items.find((r) => r.action === 'employee.update');
      assert.deepEqual(row.payload, {
        employee_id: e.id, personnel_no: e.personnel_no, changed_fields: ['department'],
        old: { department: 'Alt', exit_date: null }, new: { department: 'Neu', exit_date: null },
      });
    });
    test('PATCH validation: empty body, exit before entry, bad date', async () => {
      const e = await createEmployee(hr, { entry_date: '2025-01-01' });
      assert.equal((await hr('PATCH', `/api/employees/${e.id}`, {})).status, 400);
      assert.equal((await hr('PATCH', `/api/employees/${e.id}`, { exit_date: '2024-12-31' })).status, 400);
      assert.equal((await hr('PATCH', `/api/employees/${e.id}`, { exit_date: '2025-13-01' })).status, 400);
      assert.equal((await hr('PATCH', '/api/employees/00000000-0000-4000-8000-000000000000', { department: 'x' })).status, 404);
    });
  });

  describe('journey: new starter, block, check, correction', () => {
    let emp; let exposure; let check;
    test('HR adds a mandatory exposure: obligation due, employee blocked', async () => {
      emp = await createEmployee(hr, { personnel_no: 'J-1', first_name: 'Nina', last_name: 'Neustart', entry_date: '2026-11-15' });
      const res = await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-15', note: 'Presse' });
      assert.equal(res.status, 201);
      exposure = res.body;
      assert.equal(exposure.occasion_code, 'noise-85');
      assert.equal(exposure.start_date, '2026-11-15');
      assert.equal(exposure.end_date, null);
      const d = await hr('GET', `/api/employees/${emp.id}`);
      assert.equal(d.status, 200);
      assert.deepEqual(Object.keys(d.body).sort(), ['checks', 'employee', 'exposures', 'obligations', 'offers']);
      const o = d.body.obligations[0];
      assert.equal(o.due_on, '2026-11-15');
      assert.equal(o.status, 'overdue');
      assert.equal(o.blocking, true);
      const dash = await doc('GET', '/api/dashboard');
      assert.ok(dash.body.blocked.some((b) => b.employee.id === emp.id && b.occasions[0].occasion_code === 'noise-85'));
    });
    test('exposure validation: unknown occasion 400, duplicate open exposure 409, missing start 400', async () => {
      let res = await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'nope', start_date: '2026-11-15' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'unknown_occasion');
      res = await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-20' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'exposure_exists');
      res = await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85' });
      assert.equal(res.status, 400);
    });
    test('check validation: future date 400, no exposure 409, missing certificate flag 400, next_due_on before 400', async () => {
      let res = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2026-12-03' }));
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'performed_in_future');
      res = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ occasion_code: 'display-work' }));
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'no_exposure');
      res = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ certificate_issued: undefined }));
      assert.equal(res.status, 400);
      res = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ next_due_on: '2026-12-01' }));
      assert.equal(res.status, 400);
      res = await doc('POST', '/api/employees/00000000-0000-4000-8000-000000000000/checks', checkBody());
      assert.equal(res.status, 404);
    });
    test('physician records the check: block ends, next due = activity start + 12 months (AMR 2.1 Nr. 3)', async () => {
      const res = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2026-11-30', findings: 'ignored' }));
      assert.equal(res.status, 201);
      check = res.body;
      assert.equal(check.performed_on, '2026-11-30');
      assert.equal(check.supersedes_id, null);
      assert.equal(check.certificate_issued, true);
      assert.ok(!('findings' in check));
      const d = await hr('GET', `/api/employees/${emp.id}`);
      const o = d.body.obligations[0];
      assert.equal(o.blocking, false);
      assert.equal(o.last_check_on, '2026-11-30');
      assert.equal(o.due_on, '2027-11-15');
      assert.equal(o.status, 'ok');
    });
    test('correction: 201 with supersedes_id; old check marked superseded', async () => {
      let res = await doc('POST', `/api/checks/${check.id}/correct`, checkBody({ performed_on: '2026-11-29' }));
      assert.equal(res.status, 400, 'correction_reason is required');
      res = await doc('POST', `/api/checks/${check.id}/correct`, checkBody({ performed_on: '2026-11-29', correction_reason: 'Tippfehler im Datum' }));
      assert.equal(res.status, 201);
      assert.equal(res.body.supersedes_id, check.id);
      assert.equal(res.body.correction_reason, 'Tippfehler im Datum');
      const d = await hr('GET', `/api/employees/${emp.id}`);
      assert.equal(d.body.checks.length, 2);
      const old = d.body.checks.find((c) => c.id === check.id);
      assert.equal(old.superseded_by, res.body.id);
      assert.equal(d.body.obligations[0].last_check_on, '2026-11-29');
      assert.equal(d.body.obligations[0].due_on, '2027-11-15');
      // The superseded check cannot be corrected again.
      const again = await doc('POST', `/api/checks/${check.id}/correct`, checkBody({ correction_reason: 'nochmal' }));
      assert.equal(again.status, 409);
      assert.equal(again.body.error, 'check_superseded');
      assert.equal((await doc('POST', '/api/checks/00000000-0000-4000-8000-000000000000/correct', checkBody({ correction_reason: 'x' }))).status, 404);
      const a = await audit('GET', `/api/audit?entity_id=${res.body.id}`);
      assert.equal(a.body.items[0].action, 'check.correct');
      assert.equal(a.body.items[0].payload.supersedes_id, check.id);
    });
    test('ending an exposure: 200, ended twice 409, end before start 400', async () => {
      assert.equal((await hr('POST', `/api/exposures/${exposure.id}/end`, { end_date: '2026-11-01' })).status, 400);
      const res = await hr('POST', `/api/exposures/${exposure.id}/end`, { end_date: '2026-12-01' });
      assert.equal(res.status, 200);
      assert.equal(res.body.end_date, '2026-12-01');
      assert.equal((await hr('POST', `/api/exposures/${exposure.id}/end`, { end_date: '2026-12-01' })).status, 409);
      assert.equal((await hr('POST', '/api/exposures/00000000-0000-4000-8000-000000000000/end', { end_date: '2026-12-01' })).status, 404);
      const d = await hr('GET', `/api/employees/${emp.id}`);
      assert.equal(d.body.obligations[0].status, 'ended');
    });
  });

  describe('journey: offer declined, due again', () => {
    let emp; let offer;
    test('HR sends an offer (201, pending)', async () => {
      emp = await createEmployee(hr, { personnel_no: 'J-2', entry_date: '2023-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2023-01-10' });
      const res = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-20' });
      assert.equal(res.status, 201);
      offer = res.body;
      assert.equal(offer.response, 'pending');
      assert.equal(offer.responded_on, null);
      assert.equal(offer.offered_on, '2026-11-20');
      const dash = await hr('GET', '/api/dashboard');
      assert.ok(dash.body.counts.offers_pending >= 1);
    });
    test('offer validation: duplicate day 409, not applicable 409, no exposure 409', async () => {
      let res = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-20' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'offer_exists');
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-01' });
      res = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'noise-85', offered_on: '2026-11-20' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'offer_not_applicable');
      res = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'carcinogen-k1', offered_on: '2026-11-20' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'no_exposure');
    });
    test('employee declines: a new offer row (201); the duty returns at the interval', async () => {
      let res = await doc('POST', `/api/offers/${offer.id}/response`, { response: 'maybe', responded_on: '2026-11-25' });
      assert.equal(res.status, 400);
      res = await doc('POST', `/api/offers/${offer.id}/response`, { response: 'declined', responded_on: '2026-11-19' });
      assert.equal(res.status, 400, 'response before offer');
      res = await doc('POST', `/api/offers/${offer.id}/response`, { response: 'declined', responded_on: '2026-11-25' });
      assert.equal(res.status, 201);
      assert.notEqual(res.body.id, offer.id);
      assert.equal(res.body.response, 'declined');
      assert.equal(res.body.offered_on, '2026-11-20');
      const again = await hr('POST', `/api/offers/${offer.id}/response`, { response: 'accepted', responded_on: '2026-11-26' });
      assert.equal(again.status, 409);
      assert.equal(again.body.error, 'offer_answered');
      const d = await hr('GET', `/api/employees/${emp.id}`);
      const o = d.body.obligations.find((x) => x.occasion_code === 'display-work');
      assert.equal(o.offer_state.response, 'declined');
      assert.equal(o.due_on, '2029-11-20');
      assert.equal(d.body.offers.length, 2);
      assert.equal(d.body.offers.filter((x) => x.latest).length, 1);
      assert.equal((await hr('POST', '/api/offers/00000000-0000-4000-8000-000000000000/response', { response: 'accepted', responded_on: TODAY })).status, 404);
    });
  });

  describe('journey: exit with carcinogen exposure', () => {
    test('exit date ends exposures and opens the post-exposure offer', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'J-3', entry_date: '2015-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'carcinogen-k1', start_date: '2015-01-01' });
      await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ occasion_code: 'carcinogen-k1', performed_on: '2026-06-01' }));
      // Before the exit, an offer for the mandatory carcinogen check is not applicable.
      assert.equal((await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'carcinogen-k1', offered_on: TODAY })).status, 409);
      const res = await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2026-11-30' });
      assert.equal(res.status, 200);
      assert.equal(res.body.exit_date, '2026-11-30');
      const d = await hr('GET', `/api/employees/${emp.id}`);
      assert.equal(d.body.exposures[0].end_date, '2026-11-30');
      const o = d.body.obligations[0];
      assert.equal(o.post_exposure, true);
      assert.equal(o.due_on, '2027-06-01');
      assert.equal(o.blocking, false);
      const off = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'carcinogen-k1', offered_on: TODAY });
      assert.equal(off.status, 201);
      const rec = await audit('GET', `/api/employees/${emp.id}/record`);
      assert.equal(rec.body.retention_until, '2066-12-02', 'last record (offer today) + 40 years');
    });
  });

  describe('plan and dashboard', () => {
    test('GET /api/plan: sorted by due_on, overdue included by default, from/to filter', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'PL-1', entry_date: '2020-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'wet-work-4h', start_date: '2020-01-01' });
      const res = await hr('GET', '/api/plan');
      assert.equal(res.status, 200);
      const dues = res.body.items.map((o) => o.due_on);
      assert.deepEqual(dues, [...dues].sort());
      assert.ok(res.body.items.some((o) => o.personnel_no === 'PL-1' && o.status === 'overdue'));
      const ranged = await hr('GET', `/api/plan?from=${TODAY}&to=2027-12-31`);
      assert.ok(ranged.body.items.every((o) => o.due_on >= TODAY && o.due_on <= '2027-12-31'));
      assert.ok(!ranged.body.items.some((o) => o.personnel_no === 'PL-1'));
      assert.equal((await hr('GET', '/api/plan?from=2027-02-31')).status, 400);
      assert.equal((await hr('GET', '/api/plan?from=2027-01-01&to=2026-01-01')).status, 400);
      const item = res.body.items[0];
      for (const k of ['employee_id', 'employee_name', 'personnel_no', 'occasion_code', 'occasion_title', 'kind', 'legal_ref',
        'last_check_on', 'due_on', 'status', 'blocking', 'offer_state']) assert.ok(k in item, k);
    });
    test('GET /api/dashboard: counts and lists', async () => {
      const res = await audit('GET', '/api/dashboard');
      assert.equal(res.status, 200);
      const { counts } = res.body;
      for (const k of ['employees', 'overdue', 'due_soon', 'blocked', 'offers_pending']) assert.equal(typeof counts[k], 'number', k);
      assert.equal(counts.overdue, res.body.overdue.length);
      assert.equal(counts.due_soon, res.body.due_soon.length);
      assert.equal(counts.blocked, res.body.blocked.length);
      assert.ok(res.body.overdue.every((o) => o.status === 'overdue'));
      assert.ok(res.body.blocked.some((b) => b.employee.personnel_no === 'PL-1'));
    });
  });

  describe('record, audit, users', () => {
    test('record as JSON: employee, checks incl. superseded, offers, exposures, audit, retention_until', async () => {
      const list = await hr('GET', '/api/employees?q=J-1');
      const id = list.body.items[0].id;
      const res = await audit('GET', `/api/employees/${id}/record`);
      assert.equal(res.status, 200);
      for (const k of ['employee', 'checks', 'offers', 'exposures', 'audit', 'retention_until']) assert.ok(k in res.body, k);
      assert.equal(res.body.checks.length, 2);
      assert.ok(res.body.checks.some((c) => c.superseded_by));
      assert.equal(res.body.retention_until, null, 'active employee: no retention end yet');
      const actions = res.body.audit.map((a) => a.action);
      for (const a of ['employee.create', 'exposure.create', 'check.create', 'check.correct', 'exposure.end']) assert.ok(actions.includes(a), a);
      assert.equal((await audit('GET', `/api/employees/${id}/record?format=pdf`)).status, 400);
    });
    test('record as printable HTML', async () => {
      const id = (await hr('GET', '/api/employees?q=J-1')).body.items[0].id;
      const res = await hr('GET', `/api/employees/${id}/record?format=html`);
      assert.equal(res.status, 200);
      assert.match(res.raw.headers['content-type'], /text\/html/);
      assert.match(res.body, /<h1>Vorsorgekartei<\/h1>/);
      assert.match(res.body, /Nina Neustart/);
      assert.match(res.body, /@media print/);
      assert.match(res.body, /Tippfehler im Datum/);
      assert.match(res.body, /29\.11\.2026/);
    });
    test('record HTML escapes user input', async () => {
      const e = await createEmployee(hr, { personnel_no: 'X-1', first_name: '<script>alert(1)</script>' });
      const res = await admin('GET', `/api/employees/${e.id}/record?format=html`);
      assert.doesNotMatch(res.body, /<script>alert/);
      assert.match(res.body, /&lt;script&gt;/);
    });
    test('GET /api/audit: newest first, entity filter, limit, validation', async () => {
      const res = await audit('GET', '/api/audit?limit=5');
      assert.equal(res.status, 200);
      assert.equal(res.body.items.length, 5);
      assert.ok(res.body.items[0].seq > res.body.items[4].seq);
      for (const k of ['seq', 'at', 'actor_id', 'action', 'entity', 'entity_id', 'payload', 'prev_hash', 'hash']) assert.ok(k in res.body.items[0], k);
      assert.equal((await audit('GET', '/api/audit?limit=0')).status, 400);
      assert.equal((await audit('GET', '/api/audit?entity_id=xyz')).status, 400);
    });
    test('users: list, create (201), duplicate 409, invalid role 400, short password 400', async () => {
      const list = await admin('GET', '/api/users');
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.items.map((u) => u.username).sort(), ['admin', 'audit', 'doc', 'hr']);
      assert.ok(list.body.items.every((u) => !('password_hash' in u)));
      const res = await admin('POST', '/api/users', { username: 'hr2', display_name: 'Hanna HR', role: 'hr', password: 'geheim1234' });
      assert.equal(res.status, 201);
      assert.equal(res.body.role, 'hr');
      assert.ok(!('password_hash' in res.body));
      assert.equal((await admin('POST', '/api/users', { username: 'hr2', display_name: 'X', role: 'hr', password: 'geheim1234' })).status, 409);
      assert.equal((await admin('POST', '/api/users', { username: 'x1', display_name: 'X', role: 'boss', password: 'geheim1234' })).status, 400);
      assert.equal((await admin('POST', '/api/users', { username: 'x2', display_name: 'X', role: 'hr', password: 'short' })).status, 400);
      const login = await api(ctx.app)('POST', '/api/login', { username: 'hr2', password: 'geheim1234' });
      assert.equal(login.status, 200);
    });
    test('the whole chain still verifies after all writes', async () => {
      const res = await admin('GET', '/api/audit/verify');
      assert.equal(res.body.ok, true);
      assert.equal(res.body.first_bad_seq, null);
    });
  });

  describe('data model', () => {
    test('checks has no column for medical findings', async () => {
      const { rows } = await ctx.pool.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'checks' ORDER BY column_name`);
      assert.deepEqual(rows.map((r) => r.column_name), [
        'certificate_issued', 'correction_reason', 'created_at', 'employee_id', 'id', 'next_due_on', 'occasion_id',
        'performed_on', 'physician_name', 'recorded_by', 'supersedes_id',
      ]);
    });
    test('migrations are recorded and idempotent', async () => {
      const { migrate } = await import('../src/db.js');
      assert.deepEqual(await migrate(ctx.pool), []);
      const { rows } = await ctx.pool.query('SELECT name FROM schema_migrations ORDER BY name');
      assert.deepEqual(rows.map((r) => r.name), ['001_schema.sql', '002_append_only.sql', '003_retention.sql', '004_guard_master_data.sql', '005_corrections.sql', '006_purge_recheck.sql']);
    });
  });
});
