import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { api, createEmployee, loginAll, setup } from './helpers.js';

describe('retention, legal hold, purge', () => {
  let ctx; let hr; let doc; let admin; let audit;
  const emps = {};

  async function exited(no, code, { check = '2005-03-01', exit = '2010-01-01', names = {} } = {}) {
    const e = await createEmployee(hr, { personnel_no: no, entry_date: '2000-01-01', ...names });
    await hr('POST', `/api/employees/${e.id}/exposures`, { occasion_code: code, start_date: '2000-01-01' });
    if (check) {
      const r = await doc('POST', `/api/employees/${e.id}/checks`, {
        occasion_code: code, performed_on: check, physician_name: 'Dr. A', certificate_issued: true,
      });
      assert.equal(r.status, 201);
    }
    if (exit) assert.equal((await hr('PATCH', `/api/employees/${e.id}`, { exit_date: exit })).status, 200);
    return e;
  }

  before(async () => {
    ctx = await setup('retention');
    const c = await loginAll(ctx.app);
    hr = api(ctx.app, c.hr); doc = api(ctx.app, c.doc); admin = api(ctx.app, c.admin); audit = api(ctx.app, c.audit);
    emps.old = await exited('R-OLD', 'noise-85', { names: { first_name: 'Zacharias', last_name: 'Quellenhof', birth_date: '1961-07-14' } });                       // 2010 + 15 = 2025-01-01: expired
    emps.hold = await exited('R-HOLD', 'noise-85');                     // expired, will be held
    emps.carc = await exited('R-CARC', 'carcinogen-k1');                // 2010 + 40 = 2050: kept
    emps.recent = await exited('R-NEW', 'noise-85', { exit: '2015-06-30', check: '2012-01-01' }); // 2030: kept
    emps.active = await exited('R-ACT', 'noise-85', { exit: null });    // no exit: never expired
  });
  after(() => ctx.close());

  test('GET /api/retention: retention_until and expired per employee', async () => {
    const res = await audit('GET', '/api/retention');
    assert.equal(res.status, 200);
    const by = Object.fromEntries(res.body.items.map((r) => [r.personnel_no, r]));
    assert.equal(by['R-OLD'].retention_until, '2025-01-01');
    assert.equal(by['R-OLD'].expired, true);
    assert.equal(by['R-CARC'].retention_until, '2050-01-01');
    assert.equal(by['R-CARC'].expired, false);
    assert.equal(by['R-NEW'].retention_until, '2030-06-30');
    assert.equal(by['R-ACT'].retention_until, null);
    assert.equal(by['R-ACT'].expired, false);
    for (const k of ['employee_id', 'name', 'retention_until', 'legal_hold', 'expired']) assert.ok(k in by['R-OLD'], k);
    assert.equal(by['R-OLD'].name, 'Zacharias Quellenhof');
  });

  test('legal hold: validation and audit row', async () => {
    assert.equal((await admin('POST', `/api/employees/${emps.hold.id}/legal-hold`, { legal_hold: true })).status, 400);
    assert.equal((await admin('POST', `/api/employees/${emps.hold.id}/legal-hold`, { legal_hold: 'yes', reason: 'x' })).status, 400);
    assert.equal((await admin('POST', '/api/employees/00000000-0000-4000-8000-000000000000/legal-hold', { legal_hold: true, reason: 'x' })).status, 404);
    const res = await admin('POST', `/api/employees/${emps.hold.id}/legal-hold`, { legal_hold: true, reason: 'Klage Az. 1 Ca 23/26' });
    assert.equal(res.status, 200);
    assert.equal(res.body.legal_hold, true);
    const a = await audit('GET', `/api/audit?entity_id=${emps.hold.id}`);
    const row = a.body.items.find((r) => r.action === 'employee.legal_hold');
    assert.deepEqual(row.payload, { legal_hold: true, reason: 'Klage Az. 1 Ca 23/26' });
  });

  test('dry run lists but deletes nothing and writes no audit row', async () => {
    const before = (await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    const res = await admin('POST', '/api/retention/purge', { dry_run: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.purged, [emps.old.id]);
    assert.deepEqual(res.body.kept_under_hold, [emps.hold.id]);
    assert.equal(res.body.dry_run, true);
    assert.equal((await hr('GET', `/api/employees/${emps.old.id}`)).status, 200);
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n, before);
  });

  test('purge deletes the expired employee, keeps the held one, writes retention.purge', async () => {
    const res = await admin('POST', '/api/retention/purge', { dry_run: false });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.purged, [emps.old.id]);
    assert.deepEqual(res.body.kept_under_hold, [emps.hold.id]);
    assert.equal((await hr('GET', `/api/employees/${emps.old.id}`)).status, 404);
    assert.equal((await hr('GET', `/api/employees/${emps.hold.id}`)).status, 200);
    for (const t of ['exposures', 'checks', 'offers']) {
      const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE employee_id = $1`, [emps.old.id]);
      assert.equal(rows[0].n, 0, t);
    }
    const a = await audit('GET', `/api/audit?entity_id=${emps.old.id}`);
    const row = a.body.items.find((r) => r.action === 'retention.purge');
    assert.deepEqual(row.payload, { personnel_no: 'R-OLD', retention_until: '2025-01-01', exposures: 1, offers: 0, checks: 1 });
    // Pseudonymised audit: no row of the purged employee holds the name or birth date.
    const { rows: leftovers } = await ctx.pool.query(
      `SELECT seq, action FROM audit_log WHERE payload::text ~* '(Zacharias|Quellenhof|1961-07-14)'`);
    assert.deepEqual(leftovers, []);
    const { rows: own } = await ctx.pool.query(
      `SELECT payload FROM audit_log WHERE entity_id = $1 OR payload->>'employee_id' = $1::text`, [emps.old.id]);
    assert.ok(own.length >= 4);
    for (const r of own) {
      assert.doesNotMatch(JSON.stringify(r.payload), /Zacharias|Quellenhof|first_name"\s*:|last_name"\s*:/);
    }
    // The audit log keeps the earlier rows of the purged employee, and the chain verifies.
    assert.ok(a.body.items.some((r) => r.action === 'employee.create'));
    // The skip of the held employee is logged, without names.
    const h = await audit('GET', `/api/audit?entity_id=${emps.hold.id}`);
    const skip = h.body.items.filter((r) => r.action === 'retention.purge_skipped_hold');
    assert.equal(skip.length, 1);
    assert.deepEqual(skip[0].payload, { personnel_no: 'R-HOLD', retention_until: '2025-01-01' });
    // Purged rows are no data mismatch.
    const v = await audit('GET', '/api/audit/verify');
    assert.equal(v.body.ok, true);
    assert.equal(v.body.data_ok, true);
    assert.deepEqual(v.body.mismatches, []);
    // Triggers are active again after the purge.
    await assert.rejects(ctx.pool.query('DELETE FROM checks'), /append-only/);
  });

  test('releasing the hold makes the employee purgeable', async () => {
    await admin('POST', `/api/employees/${emps.hold.id}/legal-hold`, { legal_hold: false, reason: 'Verfahren beendet' });
    const res = await admin('POST', '/api/retention/purge', { dry_run: false });
    assert.deepEqual(res.body.purged, [emps.hold.id]);
    assert.deepEqual(res.body.kept_under_hold, []);
    const again = await admin('POST', '/api/retention/purge', { dry_run: false });
    assert.deepEqual(again.body, { dry_run: false, purged: [], kept_under_hold: [] });
  });

  test('purge without a body is a dry run; a non-boolean dry_run gives 400', async () => {
    const res = await admin('POST', '/api/retention/purge', {});
    assert.equal(res.body.dry_run, true);
    assert.equal((await admin('POST', '/api/retention/purge', { dry_run: 'no' })).status, 400);
  });
});
