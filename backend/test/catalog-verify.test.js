// Version 0.5: occasions in verify, immutable catalogue versions,
// void and correction rows in verify.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readJson, upsertCatalog } from '../src/catalog.js';
import { api, createEmployee, FIXTURES, loginAll, rawClient, setup } from './helpers.js';

describe('catalogue and verify (item 12)', () => {
  let ctx; let c; let verify;
  const catalog = () => readJson(path.join(FIXTURES, 'occasions.json'));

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
    ctx = await setup('catalog_verify');
    c = await loginAll(ctx.app);
    verify = async () => (await api(ctx.app, c.audit)('GET', '/api/audit/verify')).body;
  });
  after(() => ctx.close());

  test('the catalog.load audit row carries the rule fields of every occasion', async () => {
    const { rows } = await ctx.pool.query(`SELECT payload FROM audit_log WHERE action = 'catalog.load' ORDER BY seq LIMIT 1`);
    const items = rows[0].payload.items;
    assert.equal(items.length, 5);
    const noise = items.find((o) => o.code === 'noise-85');
    assert.equal(noise.followup_months, 36);
    assert.equal(noise.first_before_start, true);
    assert.ok(noise.id);
  });

  test('loading the same file again changes nothing and writes no audit row', async () => {
    const n = (await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    await upsertCatalog(ctx.pool, await catalog());
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n, n);
  });

  test('a changed occasion under an existing catalog_version fails the load', async () => {
    const cat = await catalog();
    cat.occasions.find((o) => o.code === 'noise-85').followup_months = 60;
    await assert.rejects(upsertCatalog(ctx.pool, cat), /catalog_version 2026-12-02-test.*noise-85.*followup_months/);
    const { rows } = await ctx.pool.query(`SELECT followup_months FROM occasions WHERE code = 'noise-85'`);
    assert.deepEqual(rows.map((r) => r.followup_months), [36]);
  });

  test('a new catalog_version loads beside the old one', async () => {
    const cat = await catalog();
    cat.catalog_version = '2026-12-04-test';
    cat.occasions.find((o) => o.code === 'noise-85').followup_months = 24;
    await upsertCatalog(ctx.pool, cat);
    const { rows } = await ctx.pool.query(`SELECT catalog_version, followup_months FROM occasions WHERE code = 'noise-85' ORDER BY catalog_version`);
    assert.deepEqual(rows, [{ catalog_version: '2026-12-02-test', followup_months: 36 }, { catalog_version: '2026-12-04-test', followup_months: 24 }]);
    assert.equal((await verify()).ok, true);
  });

  test('catalog values are validated', async () => {
    const cat = await catalog();
    cat.catalog_version = 'bad';
    cat.occasions[0].followup_months = -3;
    await assert.rejects(upsertCatalog(ctx.pool, cat), /followup_months/);
  });

  test('occasions rows cannot be updated; a change by the owner fails verify', async () => {
    await assert.rejects(ctx.pool.query(`UPDATE occasions SET followup_months = 99 WHERE code = 'noise-85'`), /append-only table occasions/);
    const { rows } = await ctx.pool.query(`SELECT id FROM occasions WHERE code = 'noise-85' AND catalog_version = '2026-12-02-test'`);
    await asOwner('occasions', 'occasions_immutable', `UPDATE occasions SET followup_months = 99 WHERE id = $1`, [rows[0].id]);
    const v = await verify();
    assert.equal(v.ok, false);
    assert.deepEqual(v.mismatches, [{ entity: 'occasion', entity_id: rows[0].id, reason: 'fields_differ', fields: ['followup_months'] }]);
    await asOwner('occasions', 'occasions_immutable', `UPDATE occasions SET followup_months = 36 WHERE id = $1`, [rows[0].id]);
    assert.equal((await verify()).ok, true);
  });

  test('void rows and correction rows are in verify', async () => {
    const hr = api(ctx.app, c.hr);
    const doc = api(ctx.app, c.doc);
    const emp = await createEmployee(hr, { entry_date: '2025-01-01' });
    const x = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2025-01-01' })).body;
    const x2 = (await hr('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'noise-85', start_date: '2025-01-02', correction_reason: 'Datum' })).body;
    const chk = (await doc('POST', `/api/employees/${emp.id}/checks`, {
      occasion_code: 'noise-85', performed_on: '2025-01-02', physician_name: 'Dr. A', certificate_issued: true,
    })).body;
    const cv = (await doc('POST', `/api/checks/${chk.id}/void`, { reason: 'Falsche Person' })).body;
    assert.equal((await verify()).ok, true);

    await asOwner('check_voids', 'check_voids_append_only', `UPDATE check_voids SET reason = 'anders' WHERE id = $1`, [cv.id]);
    let v = await verify();
    assert.deepEqual(v.mismatches, [{ entity: 'check_void', entity_id: cv.id, reason: 'fields_differ', fields: ['reason'] }]);
    await asOwner('check_voids', 'check_voids_append_only', `UPDATE check_voids SET reason = 'Falsche Person' WHERE id = $1`, [cv.id]);

    await asOwner('exposures', 'exposures_guard', `UPDATE exposures SET correction_reason = 'anders' WHERE id = $1`, [x2.id]);
    v = await verify();
    assert.deepEqual(v.mismatches, [{ entity: 'exposure', entity_id: x2.id, reason: 'fields_differ', fields: ['correction_reason'] }]);
    await asOwner('exposures', 'exposures_guard', `UPDATE exposures SET correction_reason = 'Datum' WHERE id = $1`, [x2.id]);

    // A deleted void row brings the check back into planning: verify must see it.
    await asOwner('check_voids', 'check_voids_append_only', 'DELETE FROM check_voids WHERE id = $1', [cv.id]);
    v = await verify();
    assert.deepEqual(v.mismatches, [{ entity: 'check_void', entity_id: cv.id, reason: 'row_missing' }]);
  });

  test('upgrade: occasions without rule fields in the audit log get one catalog.baseline row', async () => {
    const old = await setup('catalog_baseline', { catalog: false });
    try {
      const cookies = await loginAll(old.app);
      // A pre-0.5 load: the row exists, the audit row has only a count.
      await old.pool.query(`INSERT INTO occasions (code, catalog_version, title_de, kind, legal_ref, source)
                            VALUES ('old-one', 'v0', 'Alt', 'wish', 'ArbMedVV § 5a', 'test')`);
      const v0 = (await api(old.app, cookies.audit)('GET', '/api/audit/verify')).body;
      assert.equal(v0.ok, false);
      assert.equal(v0.mismatches[0].reason, 'no_audit_row');
      await upsertCatalog(old.pool, await catalog());
      const { rows } = await old.pool.query(`SELECT action, payload FROM audit_log WHERE entity = 'catalog' ORDER BY seq`);
      assert.deepEqual(rows.map((r) => r.action), ['catalog.baseline', 'catalog.load']);
      assert.deepEqual(rows[0].payload.items.map((i) => i.code), ['old-one']);
      assert.equal((await api(old.app, cookies.audit)('GET', '/api/audit/verify')).body.ok, true);
      // Only once: a later row without audit is not legalised by the next start.
      await old.pool.query(`INSERT INTO occasions (code, catalog_version, title_de, kind, legal_ref, source)
                            VALUES ('sneaky', 'v0', 'X', 'wish', 'x', 'x')`);
      await upsertCatalog(old.pool, await catalog());
      assert.equal((await api(old.app, cookies.audit)('GET', '/api/audit/verify')).body.ok, false);
    } finally {
      await old.close();
    }
  });
});
