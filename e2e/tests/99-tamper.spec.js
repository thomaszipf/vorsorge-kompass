// Journey 8: tamper test. Runs LAST among the journeys because it breaks the hash chain.
// (a) a direct SQL update on checks, employees or exposures is refused by the triggers;
// (b) a checks row changed with the triggers bypassed makes the data cross-check fail
//     (the chain stays intact); the row is restored afterwards;
// (c) an audit row changed with the triggers bypassed makes audit/verify fail at that seq.
const { test, expect } = require('@playwright/test');
const { Client } = require('pg');
const { loginUI, apiAs, json, shot } = require('./helpers');

const DATABASE_URL = process.env.DATABASE_URL;

test.describe.serial('Journey 8: tamper test', () => {
  test.skip(!DATABASE_URL, 'DATABASE_URL not set');
  let db;
  test.beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
  });
  test.afterAll(async () => { await db?.end(); });

  test('(a) direct UPDATE/DELETE on checks and audit_log is refused by the trigger', async () => {
    const { rows } = await db.query('SELECT id, performed_on FROM checks ORDER BY created_at LIMIT 1');
    expect(rows).toHaveLength(1);
    const id = rows[0].id;
    await expect(db.query(`UPDATE checks SET performed_on = '2000-01-01' WHERE id = $1`, [id]))
      .rejects.toThrow(/append-only table checks: UPDATE is not allowed/);
    await expect(db.query('DELETE FROM checks WHERE id = $1', [id]))
      .rejects.toThrow(/append-only table checks: DELETE is not allowed/);
    await expect(db.query(`UPDATE offers SET response = 'accepted'`))
      .rejects.toThrow(/append-only table offers: UPDATE is not allowed/);
    await expect(db.query(`UPDATE audit_log SET payload = '{}'::jsonb WHERE seq = 1`))
      .rejects.toThrow(/append-only table audit_log: UPDATE is not allowed/);
    await expect(db.query('DELETE FROM audit_log WHERE seq = 1'))
      .rejects.toThrow(/append-only table audit_log: DELETE is not allowed/);
    await expect(db.query('TRUNCATE audit_log'))
      .rejects.toThrow(/TRUNCATE is not allowed/);
    await expect(db.query(`UPDATE employees SET personnel_no = 'X' WHERE id = (SELECT employee_id FROM checks WHERE id = $1)`, [id]))
      .rejects.toThrow(/guarded table employees: UPDATE of personnel_no is not allowed/);
    await expect(db.query(`DELETE FROM exposures WHERE employee_id = (SELECT employee_id FROM checks WHERE id = $1)`, [id]))
      .rejects.toThrow(/guarded table exposures: DELETE is not allowed/);
    // nothing changed
    const after = await db.query('SELECT performed_on FROM checks WHERE id = $1', [id]);
    expect(after.rows[0].performed_on).toEqual(rows[0].performed_on);
  });

  test('(b) a checks row changed with triggers bypassed fails the data cross-check', async ({ page }, testInfo) => {
    const auditor = await apiAs('audit');
    expect(await json(await auditor.get('/api/audit/verify'), 200))
      .toMatchObject({ ok: true, first_bad_seq: null, data_ok: true, mismatches: [] });

    const { rows } = await db.query('SELECT id, physician_name FROM checks ORDER BY created_at LIMIT 1');
    const { id, physician_name: original } = rows[0];
    const setName = async (name) => {
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL session_replication_role = replica');
        const r = await db.query('UPDATE checks SET physician_name = $2 WHERE id = $1', [id, name]);
        expect(r.rowCount).toBe(1);
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    };
    await setName('Dr. Manipuliert');
    try {
      const v = await json(await auditor.get('/api/audit/verify'), 200);
      expect(v).toMatchObject({ ok: false, first_bad_seq: null, data_ok: false });
      expect(v.mismatches).toEqual([{ entity: 'check', entity_id: id, reason: 'fields_differ', fields: ['physician_name'] }]);

      await loginUI(page, 'audit');
      await page.getByTestId('nav-audit').click();
      await expect(page.getByTestId('audit-table')).toBeVisible();
      await page.getByTestId('audit-verify').click();
      const res = page.getByTestId('audit-verify-result');
      await expect(res).toHaveAttribute('data-ok', 'false');
      await expect(res).toHaveAttribute('data-data-ok', 'false');
      await expect(res).toHaveAttribute('data-first-bad-seq', '');
      await expect(res).toContainText('Kette intakt.');
      await expect(page.getByTestId('audit-verify-data')).toContainText('Daten weichen vom Prüfprotokoll ab: 1 Datensatz.');
      await expect(page.getByTestId(`audit-mismatch-${id}`)).toContainText('Vorsorge');
      await expect(page.getByTestId(`audit-mismatch-${id}`)).toContainText('Felder geändert: physician_name');
      await shot(page, testInfo, '08-tamper-data-mismatch');
    } finally {
      await setName(original);
    }
    expect(await json(await auditor.get('/api/audit/verify'), 200)).toMatchObject({ ok: true, data_ok: true });
    await auditor.dispose();
  });

  test('(c) an audit row changed with triggers bypassed breaks the chain at that seq', async ({ page }, testInfo) => {
    const auditor = await apiAs('audit');
    expect(await json(await auditor.get('/api/audit/verify'), 200)).toMatchObject({ ok: true, first_bad_seq: null });

    const { rows } = await db.query('SELECT max(seq)::int AS max FROM audit_log');
    const seq = rows[0].max - 3;
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL session_replication_role = replica');
      const r = await db.query(
        `UPDATE audit_log SET payload = payload || '{"tampered": true}'::jsonb WHERE seq = $1`, [seq]);
      expect(r.rowCount).toBe(1);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    // the trigger is active again after the transaction
    await expect(db.query(`UPDATE audit_log SET payload = '{}'::jsonb WHERE seq = $1`, [seq]))
      .rejects.toThrow(/append-only/);

    const v = await json(await auditor.get('/api/audit/verify'), 200);
    expect(v).toMatchObject({ ok: false, first_bad_seq: seq });

    await loginUI(page, 'audit');
    await page.getByTestId('nav-audit').click();
    await expect(page.getByTestId('audit-table')).toBeVisible();
    await page.getByTestId('audit-limit').selectOption('50');
    await expect(page.locator('[data-testid^="audit-row-"]')).toHaveCount(50);
    await expect(page.getByTestId(`audit-row-${seq}`)).toBeVisible();
    await page.getByTestId('audit-verify').click();
    const res = page.getByTestId('audit-verify-result');
    await expect(res).toHaveAttribute('data-ok', 'false');
    await expect(res).toHaveAttribute('data-first-bad-seq', String(seq));
    await expect(res).toContainText(`Kette gebrochen ab Eintrag Nr. ${seq}.`);
    await expect(page.getByTestId(`audit-row-${seq}`)).toHaveClass(/row-blocked/);
    await page.getByTestId(`audit-row-${seq}`).scrollIntoViewIfNeeded();
    await shot(page, testInfo, '08-tamper-chain-broken');
    await auditor.dispose();
  });
});
