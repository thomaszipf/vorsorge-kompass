import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { appendAudit, canonicalJson, computeHash, GENESIS_HASH } from '../src/audit.js';
import { withTx } from '../src/db.js';
import { api, createEmployee, loginAll, rawClient, setup } from './helpers.js';

describe('canonical JSON and hash', () => {
  test('keys sorted at every level, no spaces', () => {
    assert.equal(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 'ä' }], c: null } }), '{"a":{"c":null,"d":[1,{"y":"ä","z":1}]},"b":1}');
    assert.equal(canonicalJson({ a: undefined, b: true }), '{"b":true}');
  });
  test('hash = sha256(prev_hash || canonical_json(row))', () => {
    const row = { seq: 1, at: '2026-12-02T10:00:00.000Z', actor_id: null, action: 'x', entity: 'y', entity_id: null, payload: { k: 'v' } };
    const expected = crypto.createHash('sha256')
      .update(GENESIS_HASH + '{"action":"x","actor_id":null,"at":"2026-12-02T10:00:00.000Z","entity":"y","entity_id":null,"payload":{"k":"v"},"seq":1}')
      .digest('hex');
    assert.equal(computeHash(GENESIS_HASH, row), expected);
  });
});

describe('append-only and hash chain (database)', () => {
  let ctx; let cookies; let emp; let check; let offer;
  before(async () => {
    ctx = await setup('audit');
    cookies = await loginAll(ctx.app);
    const hr = api(ctx.app, cookies.hr);
    emp = await createEmployee(hr, { entry_date: '2025-01-01' });
    await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2025-01-01' });
    await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2025-01-01' });
    offer = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2025-01-02' })).body;
    check = (await api(ctx.app, cookies.doc)('POST', `/api/employees/${emp.id}/checks`, {
      occasion_code: 'noise-85', performed_on: '2025-01-01', physician_name: 'Dr. A', certificate_issued: true,
    })).body;
  });
  after(() => ctx.close());

  test('UPDATE and DELETE on checks are rejected', async () => {
    await assert.rejects(ctx.pool.query('UPDATE checks SET physician_name = $1 WHERE id = $2', ['X', check.id]), /append-only/);
    await assert.rejects(ctx.pool.query('DELETE FROM checks WHERE id = $1', [check.id]), /append-only/);
    await assert.rejects(ctx.pool.query('TRUNCATE checks CASCADE'), /append-only/);
  });

  test('UPDATE and DELETE on offers are rejected', async () => {
    await assert.rejects(ctx.pool.query(`UPDATE offers SET response = 'accepted' WHERE id = $1`, [offer.id]), /append-only/);
    await assert.rejects(ctx.pool.query('DELETE FROM offers WHERE id = $1', [offer.id]), /append-only/);
  });

  test('UPDATE and DELETE on audit_log are rejected, even with ohs.purge = on', async () => {
    await assert.rejects(ctx.pool.query(`UPDATE audit_log SET action = 'x' WHERE seq = 1`), /append-only/);
    await assert.rejects(ctx.pool.query('DELETE FROM audit_log WHERE seq = 1'), /append-only/);
    await assert.rejects(withTx(ctx.pool, async (c) => {
      await c.query(`SELECT set_config('ohs.purge', 'on', true)`);
      await c.query('DELETE FROM audit_log WHERE seq = 1');
    }), /append-only/);
  });

  test('the ohs.purge escape allows DELETE on checks only inside its transaction', async () => {
    await assert.rejects(withTx(ctx.pool, async (c) => {
      await c.query(`SELECT set_config('ohs.purge', 'on', true)`);
      await c.query('DELETE FROM checks WHERE id = $1', [check.id]);
      throw new Error('rollback on purpose');
    }), /rollback on purpose/);
    // UPDATE stays forbidden even with the escape.
    await assert.rejects(withTx(ctx.pool, async (c) => {
      await c.query(`SELECT set_config('ohs.purge', 'on', true)`);
      await c.query('UPDATE checks SET physician_name = $1 WHERE id = $2', ['X', check.id]);
    }), /append-only/);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM checks');
    assert.equal(rows[0].n, 1);
  });

  test('every write wrote its audit row; verify is ok', async () => {
    const { rows } = await ctx.pool.query('SELECT action FROM audit_log ORDER BY seq');
    const actions = rows.map((r) => r.action);
    for (const a of ['employee.create', 'exposure.create', 'offer.create', 'check.create']) assert.ok(actions.includes(a), a);
    const res = await api(ctx.app, cookies.audit)('GET', '/api/audit/verify');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, rows: rows.length, first_bad_seq: null, data_ok: true, mismatch_count: 0, mismatches: [] });
  });

  test('the chain links every row to the one before', async () => {
    const { rows } = await ctx.pool.query('SELECT seq, prev_hash, hash FROM audit_log ORDER BY seq');
    assert.equal(rows[0].prev_hash, GENESIS_HASH);
    for (let i = 1; i < rows.length; i++) {
      assert.equal(rows[i].prev_hash, rows[i - 1].hash);
      assert.equal(rows[i].seq, rows[i - 1].seq + 1);
    }
  });

  test('concurrent writes do not fork the chain', async () => {
    const hr = api(ctx.app, cookies.hr);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => createEmployee(hr, { personnel_no: `CC-${i}` })));
    assert.equal(results.length, 12);
    const res = await api(ctx.app, cookies.admin)('GET', '/api/audit/verify');
    assert.equal(res.body.ok, true);
    const { rows } = await ctx.pool.query('SELECT count(DISTINCT prev_hash)::int AS d, count(*)::int AS n FROM audit_log');
    assert.equal(rows[0].d, rows[0].n);
  });

  test('a rolled back write leaves no audit row', async () => {
    const before = (await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    await assert.rejects(withTx(ctx.pool, async (c) => {
      await appendAudit(c, { action: 'test.x', entity: 'test', payload: { a: 1 } });
      throw new Error('boom');
    }), /boom/);
    const afterN = (await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    assert.equal(afterN, before);
  });

  test('tamper: a changed payload makes verify fail at that seq', async () => {
    const { rows } = await ctx.pool.query(`SELECT seq FROM audit_log WHERE action = 'check.create' ORDER BY seq LIMIT 1`);
    const seq = rows[0].seq;
    const raw = await rawClient(ctx.schema);
    try {
      await raw.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only');
      await raw.query(`UPDATE audit_log SET payload = jsonb_set(payload, '{physician_name}', '"Dr. Falsch"') WHERE seq = $1`, [seq]);
      await raw.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only');
    } finally {
      await raw.end();
    }
    const res = await api(ctx.app, cookies.audit)('GET', '/api/audit/verify');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.first_bad_seq, seq);
    assert.ok(res.body.rows > seq);
  });

  test('tamper: a deleted row makes verify fail at the following seq', async () => {
    const ctx2 = await setup('audit_del');
    try {
      const c = await loginAll(ctx2.app);
      const hr = api(ctx2.app, c.hr);
      await createEmployee(hr);
      await createEmployee(hr);
      const raw = await rawClient(ctx2.schema);
      await raw.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only');
      const { rows } = await raw.query('SELECT seq FROM audit_log ORDER BY seq DESC LIMIT 2');
      await raw.query('DELETE FROM audit_log WHERE seq = $1', [rows[1].seq]);
      await raw.end();
      const res = await api(ctx2.app, c.audit)('GET', '/api/audit/verify');
      assert.equal(res.body.ok, false);
      assert.equal(res.body.first_bad_seq, rows[0].seq);
    } finally {
      await ctx2.close();
    }
  });
});

describe('verify: data rows against the audit log', () => {
  let ctx; let cookies; let emp; let exposure; let check; let offer; let verify;

  /** Runs SQL as the database owner with one trigger disabled (tampering). */
  async function asOwner(table, trigger, sql, params = []) {
    const raw = await rawClient(ctx.schema);
    try {
      await raw.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
      await raw.query(sql, params);
      await raw.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
    } finally {
      await raw.end();
    }
  }

  before(async () => {
    ctx = await setup('audit_data');
    cookies = await loginAll(ctx.app);
    const hr = api(ctx.app, cookies.hr);
    verify = async () => (await api(ctx.app, cookies.audit)('GET', '/api/audit/verify')).body;
    emp = await createEmployee(hr, { entry_date: '2025-01-01', first_name: 'Klara', last_name: 'Kontrolle' });
    exposure = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2025-01-01' })).body;
    await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2025-01-01' });
    offer = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2025-01-02' })).body;
    await hr('POST', `/api/offers/${offer.id}/response`, { response: 'declined', responded_on: '2025-01-03' });
    check = (await api(ctx.app, cookies.doc)('POST', `/api/employees/${emp.id}/checks`, {
      occasion_code: 'noise-85', performed_on: '2025-01-01', physician_name: 'Dr. A', certificate_issued: true, next_due_on: '2026-01-01',
    })).body;
    await api(ctx.app, cookies.doc)('POST', `/api/checks/${check.id}/correct`, {
      occasion_code: 'noise-85', performed_on: '2025-01-02', physician_name: 'Dr. A', certificate_issued: true, correction_reason: 'Datum',
    });
    await hr('PATCH', `/api/employees/${emp.id}`, { department: 'Lager' });
    await api(ctx.app, cookies.admin)('POST', `/api/employees/${emp.id}/legal-hold`, { legal_hold: true, reason: 'Test' });
  });
  after(() => ctx.close());

  test('untouched data: ok, data_ok, no mismatches', async () => {
    const v = await verify();
    assert.equal(v.ok, true);
    assert.equal(v.data_ok, true);
    assert.equal(v.first_bad_seq, null);
    assert.deepEqual(v.mismatches, []);
  });

  test('a checks row changed with the trigger disabled fails verify and names the check', async () => {
    await asOwner('checks', 'checks_append_only', `UPDATE checks SET physician_name = 'Dr. Falsch' WHERE id = $1`, [check.id]);
    const v = await verify();
    assert.equal(v.ok, false);
    assert.equal(v.data_ok, false);
    assert.equal(v.first_bad_seq, null); // the chain itself is intact
    assert.deepEqual(v.mismatches, [{ entity: 'check', entity_id: check.id, reason: 'fields_differ', fields: ['physician_name'] }]);
    await asOwner('checks', 'checks_append_only', `UPDATE checks SET physician_name = 'Dr. A' WHERE id = $1`, [check.id]);
    assert.equal((await verify()).ok, true);
  });

  test('an employees department change fails verify', async () => {
    await asOwner('employees', 'employees_guard', `UPDATE employees SET department = 'Verwaltung' WHERE id = $1`, [emp.id]);
    const v = await verify();
    assert.equal(v.ok, false);
    assert.equal(v.data_ok, false);
    assert.deepEqual(v.mismatches, [{ entity: 'employee', entity_id: emp.id, reason: 'fields_differ', fields: ['department'] }]);
    await asOwner('employees', 'employees_guard', `UPDATE employees SET department = 'Lager' WHERE id = $1`, [emp.id]);
    assert.equal((await verify()).ok, true);
  });

  test('a change of an allowed column without the API is found too (trigger does not catch it)', async () => {
    await ctx.pool.query('UPDATE employees SET legal_hold = false WHERE id = $1', [emp.id]);
    const v = await verify();
    assert.equal(v.data_ok, false);
    assert.deepEqual(v.mismatches.map((m) => m.fields), [['legal_hold']]);
    await ctx.pool.query('UPDATE employees SET legal_hold = true WHERE id = $1', [emp.id]);
    assert.equal((await verify()).ok, true);
  });

  test('an exposures end_date change fails verify', async () => {
    await ctx.pool.query(`UPDATE exposures SET end_date = '2025-06-30' WHERE id = $1`, [exposure.id]);
    const v = await verify();
    assert.equal(v.ok, false);
    assert.equal(v.data_ok, false);
    assert.deepEqual(v.mismatches, [{ entity: 'exposure', entity_id: exposure.id, reason: 'fields_differ', fields: ['end_date'] }]);
    await ctx.pool.query('UPDATE exposures SET end_date = NULL WHERE id = $1', [exposure.id]);
    assert.equal((await verify()).ok, true);
  });

  test('an offers row changed with the trigger disabled fails verify', async () => {
    await asOwner('offers', 'offers_append_only', `UPDATE offers SET response = 'accepted' WHERE id = $1`, [offer.id]);
    const v = await verify();
    assert.deepEqual(v.mismatches, [{ entity: 'offer', entity_id: offer.id, reason: 'fields_differ', fields: ['response'] }]);
    await asOwner('offers', 'offers_append_only', `UPDATE offers SET response = 'pending' WHERE id = $1`, [offer.id]);
    assert.equal((await verify()).ok, true);
  });

  test('guard triggers: employees and exposures allow only the API columns, no DELETE', async () => {
    await assert.rejects(ctx.pool.query(`UPDATE employees SET personnel_no = 'X' WHERE id = $1`, [emp.id]), /guarded table employees: UPDATE of personnel_no/);
    await assert.rejects(ctx.pool.query(`UPDATE employees SET first_name = 'X', department = 'Y' WHERE id = $1`, [emp.id]), /UPDATE of first_name is not allowed/);
    await assert.rejects(ctx.pool.query('DELETE FROM employees WHERE id = $1', [emp.id]), /guarded table employees: DELETE/);
    await assert.rejects(ctx.pool.query('TRUNCATE employees CASCADE'), /TRUNCATE is not allowed/);
    await assert.rejects(ctx.pool.query(`UPDATE exposures SET start_date = '2024-01-01' WHERE id = $1`, [exposure.id]), /guarded table exposures: UPDATE of start_date/);
    await assert.rejects(ctx.pool.query('DELETE FROM exposures WHERE id = $1', [exposure.id]), /guarded table exposures: DELETE/);
    await assert.rejects(ctx.pool.query('TRUNCATE exposures CASCADE'), /TRUNCATE is not allowed/);
  });

  test('a row without audit row and a deleted row are mismatches', async () => {
    const ins = await ctx.pool.query(
      `INSERT INTO exposures (employee_id, occasion_id, start_date)
       SELECT $1, occasion_id, '2025-02-01' FROM exposures WHERE id = $2 RETURNING id`, [emp.id, exposure.id]);
    // ohs.purge guards against mistakes only: the owner can set it and delete.
    await withTx(ctx.pool, async (c) => {
      await c.query(`SELECT set_config('ohs.purge', 'on', true)`);
      await c.query('DELETE FROM offers WHERE id = $1', [offer.id]);
    });
    const v = await verify();
    assert.equal(v.ok, false);
    assert.equal(v.mismatch_count, 2);
    assert.deepEqual(v.mismatches, [
      { entity: 'exposure', entity_id: ins.rows[0].id, reason: 'no_audit_row' },
      { entity: 'offer', entity_id: offer.id, reason: 'row_missing' },
    ]);
  });
});
