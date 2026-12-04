// Version 0.5: voids, corrections, re-hire, date and duplicate rules.
// Each test failed before the fix it covers.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { api, createEmployee, loginAll, setup, TODAY } from './helpers.js';
import * as store from '../src/store.js';

describe('corrections and voids', () => {
  let ctx; let hr; let doc; let admin; let audit;
  before(async () => {
    ctx = await setup('corrections');
    const c = await loginAll(ctx.app);
    hr = api(ctx.app, c.hr);
    doc = api(ctx.app, c.doc);
    admin = api(ctx.app, c.admin);
    audit = api(ctx.app, c.audit);
  });
  after(() => ctx.close());

  const checkBody = (over = {}) => ({
    occasion_code: 'noise-85', performed_on: '2026-11-20', physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true, ...over,
  });
  const detail = async (id) => (await hr('GET', `/api/employees/${id}`)).body;
  const obligation = async (id, code) => (await detail(id)).obligations.find((o) => o.occasion_code === code);
  const verifyOk = async () => {
    const v = (await audit('GET', '/api/audit/verify')).body;
    assert.equal(v.ok, true, JSON.stringify(v.mismatches));
  };
  const auditRows = async (entityId) => (await audit('GET', `/api/audit?entity_id=${entityId}`)).body.items;

  async function newStarter(tag) {
    const emp = await createEmployee(hr, { personnel_no: `C-${tag}`, entry_date: '2026-11-15' });
    const x = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-15' })).body;
    return { emp, x };
  }

  // ------------------------------------------------------------ item 7: void a check

  describe('void a check (item 7)', () => {
    test('physician voids a check with reason: block returns, row stays, audited', async () => {
      const { emp } = await newStarter('V1');
      const chk = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody())).body;
      assert.equal((await obligation(emp.id, 'noise-85')).blocking, false);

      assert.equal((await doc('POST', `/api/checks/${chk.id}/void`, {})).status, 400, 'reason is required');
      assert.equal((await hr('POST', `/api/checks/${chk.id}/void`, { reason: 'x' })).status, 403);
      assert.equal((await doc('POST', '/api/checks/00000000-0000-4000-8000-000000000000/void', { reason: 'x' })).status, 404);
      const res = await doc('POST', `/api/checks/${chk.id}/void`, { reason: 'Falsche Person erfasst' });
      assert.equal(res.status, 201);
      assert.equal(res.body.check_id, chk.id);
      assert.equal(res.body.reason, 'Falsche Person erfasst');

      const d = await detail(emp.id);
      assert.equal(d.checks.length, 1, 'the voided check stays in the record');
      assert.equal(d.checks[0].voided, true);
      assert.equal(d.checks[0].void_reason, 'Falsche Person erfasst');
      const o = d.obligations[0];
      assert.equal(o.blocking, true);
      assert.equal(o.last_check_on, null);

      const again = await doc('POST', `/api/checks/${chk.id}/void`, { reason: 'nochmal' });
      assert.equal(again.status, 409);
      assert.equal(again.body.error, 'check_voided');
      const corr = await doc('POST', `/api/checks/${chk.id}/correct`, checkBody({ correction_reason: 'x' }));
      assert.equal(corr.status, 409);
      assert.equal(corr.body.error, 'check_voided');

      const html = await hr('GET', `/api/employees/${emp.id}/record?format=html`);
      assert.match(html.body, /storniert: Falsche Person erfasst/);
      const rec = await audit('GET', `/api/employees/${emp.id}/record`);
      assert.ok(rec.body.audit.some((a) => a.action === 'check.void'), 'the void is in the Kartei audit extract');
      const rows = await auditRows(res.body.id);
      assert.equal(rows[0].action, 'check.void');
      assert.equal(rows[0].payload.check_id, chk.id);
      assert.equal(rows[0].payload.employee_id, emp.id);
      await verifyOk();
    });

    test('voiding the head of a correction chain removes the whole chain from planning', async () => {
      const { emp } = await newStarter('V2');
      const c1 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody())).body;
      const c2 = (await doc('POST', `/api/checks/${c1.id}/correct`, checkBody({ performed_on: '2026-11-21', correction_reason: 'Datum' }))).body;
      const sup = await doc('POST', `/api/checks/${c1.id}/void`, { reason: 'x' });
      assert.equal(sup.status, 409);
      assert.equal(sup.body.error, 'check_superseded');
      assert.equal((await doc('POST', `/api/checks/${c2.id}/void`, { reason: 'Falsche Person' })).status, 201);
      assert.equal((await obligation(emp.id, 'noise-85')).blocking, true);
      assert.equal((await obligation(emp.id, 'noise-85')).last_check_on, null);
      await verifyOk();
    });
  });

  // ------------------------------------------------------------ item 11: dates and duplicates

  describe('future dates and duplicate checks (item 11)', () => {
    test('a second valid check for the same employee, occasion and day gives 409', async () => {
      const { emp } = await newStarter('D1');
      const c1 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody())).body;
      const dup = await doc('POST', `/api/employees/${emp.id}/checks`, checkBody());
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error, 'check_exists');
      // Another day is fine; a correction of the check to its own day is fine.
      assert.equal((await doc('POST', `/api/checks/${c1.id}/correct`, checkBody({ physician_name: 'Dr. B', correction_reason: 'Name' }))).status, 201);
      // After a void, the day is free again.
      const head = (await detail(emp.id)).checks.find((c) => !c.superseded_by);
      await doc('POST', `/api/checks/${head.id}/void`, { reason: 'Falsche Person' });
      assert.equal((await doc('POST', `/api/employees/${emp.id}/checks`, checkBody())).status, 201);
    });

    test('a correction may not collide with another valid check of that day', async () => {
      const { emp } = await newStarter('D2');
      await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2026-11-20' }));
      const c2 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2026-11-25' }))).body;
      const res = await doc('POST', `/api/checks/${c2.id}/correct`, checkBody({ performed_on: '2026-11-20', correction_reason: 'x' }));
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'check_exists');
    });

    test('future offered_on and responded_on give 400', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-F1', entry_date: '2023-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2023-01-10' });
      let res = await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-12-03' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'offered_in_future');
      const off = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: TODAY })).body;
      res = await hr('POST', `/api/offers/${off.id}/response`, { response: 'declined', responded_on: '2026-12-03' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'responded_in_future');
    });
  });

  // ------------------------------------------------------------ item 8: offers

  describe('void an offer, correct a response (item 8)', () => {
    let emp; let off;
    test('HR voids an offer: the offer leaves planning and the pending count', async () => {
      emp = await createEmployee(hr, { personnel_no: 'C-O1', entry_date: '2023-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2023-01-10' });
      off = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-20' })).body;
      const before = (await hr('GET', '/api/dashboard')).body.counts.offers_pending;
      assert.equal((await doc('POST', `/api/offers/${off.id}/void`, { reason: 'x' })).status, 403);
      assert.equal((await hr('POST', `/api/offers/${off.id}/void`, {})).status, 400);
      const res = await hr('POST', `/api/offers/${off.id}/void`, { reason: 'Falsches Datum' });
      assert.equal(res.status, 201);
      assert.deepEqual(res.body.voided_offer_ids, [off.id]);
      assert.equal((await hr('GET', '/api/dashboard')).body.counts.offers_pending, before - 1);
      const d = await detail(emp.id);
      assert.equal(d.obligations[0].offer_state, null);
      assert.equal(d.offers.length, 1);
      assert.equal(d.offers[0].voided, true);
      assert.equal(d.offers[0].void_reason, 'Falsches Datum');
      const resp = await hr('POST', `/api/offers/${off.id}/response`, { response: 'declined', responded_on: TODAY });
      assert.equal(resp.status, 409);
      assert.equal(resp.body.error, 'offer_voided');
      // The day is free again.
      off = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-20' })).body;
      assert.equal(off.response, 'pending');
      await verifyOk();
    });

    test('a wrong response is corrected with reason (new row) and a response row can be voided', async () => {
      const declined = (await hr('POST', `/api/offers/${off.id}/response`, { response: 'declined', responded_on: '2026-11-25' })).body;
      assert.equal((await hr('POST', `/api/offers/${declined.id}/correct`, { response: 'accepted', responded_on: '2026-11-25' })).status, 400);
      const pend = await hr('POST', `/api/offers/${off.id}/correct`, { response: 'accepted', responded_on: '2026-11-25', correction_reason: 'x' });
      assert.equal(pend.status, 409, 'only the latest answered row can be corrected');
      const res = await hr('POST', `/api/offers/${declined.id}/correct`, {
        response: 'accepted', responded_on: '2026-11-26', correction_reason: 'Zusage falsch übertragen',
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.supersedes_id, declined.id);
      assert.equal(res.body.response, 'accepted');
      assert.equal(res.body.correction_reason, 'Zusage falsch übertragen');
      assert.equal((await hr('POST', `/api/offers/${declined.id}/correct`, { response: 'accepted', responded_on: '2026-11-26', correction_reason: 'x' })).status, 409);
      let o = (await detail(emp.id)).obligations[0];
      assert.equal(o.offer_state.response, 'accepted');
      assert.equal((await auditRows(res.body.id))[0].action, 'offer.correct');

      // Void the corrected answer: the offer is open again (the whole answer chain goes).
      const v = await hr('POST', `/api/offers/${res.body.id}/void`, { reason: 'Keine Antwort erhalten' });
      assert.equal(v.status, 201);
      assert.deepEqual(v.body.voided_offer_ids.sort(), [declined.id, res.body.id].sort());
      o = (await detail(emp.id)).obligations[0];
      assert.equal(o.offer_state.response, 'pending');
      // The base row is the latest effective row again; voiding it voids the offer.
      const old = await hr('POST', `/api/offers/${off.id}/void`, { reason: 'x' });
      assert.equal(old.status, 201, 'the base row is the latest again and can be voided');
      await verifyOk();
    });
  });

  // ------------------------------------------------------------ item 9: master data

  describe('correct master data (item 9)', () => {
    test('HR corrects name, birth date, personnel number, entry date; audit holds no names', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-M1', first_name: 'Anna', last_name: 'Alt', birth_date: '1980-01-01', entry_date: '2020-01-01' });
      const body = { first_name: 'Annegret', last_name: 'Neuname', birth_date: '1981-02-03', personnel_no: 'C-M1b', entry_date: '2020-02-01', reason: 'Tippfehler bei der Anlage' };
      assert.equal((await doc('POST', `/api/employees/${emp.id}/correct`, body)).status, 403);
      assert.equal((await hr('POST', `/api/employees/${emp.id}/correct`, { ...body, reason: '' })).status, 400);
      assert.equal((await hr('POST', `/api/employees/${emp.id}/correct`, { reason: 'x' })).status, 400, 'no field to change');
      assert.equal((await hr('POST', `/api/employees/${emp.id}/correct`, { birth_date: '2021-01-01', reason: 'x' })).status, 400, 'birth after entry');
      const res = await hr('POST', `/api/employees/${emp.id}/correct`, body);
      assert.equal(res.status, 200);
      assert.equal(res.body.first_name, 'Annegret');
      assert.equal(res.body.last_name, 'Neuname');
      assert.equal(res.body.birth_date, '1981-02-03');
      assert.equal(res.body.personnel_no, 'C-M1b');
      assert.equal(res.body.entry_date, '2020-02-01');
      const row = (await auditRows(emp.id)).find((r) => r.action === 'employee.correct');
      assert.deepEqual(row.payload.changed_fields.sort(), ['birth_date', 'entry_date', 'first_name', 'last_name', 'personnel_no']);
      assert.deepEqual(row.payload.old, { personnel_no: 'C-M1', entry_date: '2020-01-01' });
      assert.deepEqual(row.payload.new, { personnel_no: 'C-M1b', entry_date: '2020-02-01' });
      assert.equal(row.payload.reason, 'Tippfehler bei der Anlage');
      assert.doesNotMatch(JSON.stringify(row.payload), /Anna|Annegret|Alt"|Neuname|1980-01-01|1981-02-03/);
      await verifyOk();
    });

    test('duplicate personnel number 409, entry after exit 400; the guard still refuses direct SQL', async () => {
      const a = await createEmployee(hr, { personnel_no: 'C-M2' });
      const b = await createEmployee(hr, { personnel_no: 'C-M3', entry_date: '2020-01-01' });
      const dup = await hr('POST', `/api/employees/${b.id}/correct`, { personnel_no: 'C-M2', reason: 'x' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error, 'duplicate_personnel_no');
      await hr('PATCH', `/api/employees/${b.id}`, { exit_date: '2024-01-01' });
      assert.equal((await hr('POST', `/api/employees/${b.id}/correct`, { entry_date: '2024-06-01', reason: 'x' })).status, 400);
      await assert.rejects(ctx.pool.query(`UPDATE employees SET first_name = 'X' WHERE id = $1`, [a.id]), /UPDATE of first_name is not allowed/);
    });
  });

  // ------------------------------------------------------------ item 10: exposures, exit, re-hire

  describe('correct exposures, exit and re-hire (item 10)', () => {
    test('an exposure with a wrong start date is corrected by a superseding row', async () => {
      const { emp, x } = await newStarter('X1');
      assert.equal((await hr('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'noise-85', start_date: '2026-12-10' })).status, 400);
      assert.equal((await doc('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'noise-85', start_date: '2026-12-10', correction_reason: 'x' })).status, 403);
      const res = await hr('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'noise-85', start_date: '2026-12-10', correction_reason: 'Beginn verschoben' });
      assert.equal(res.status, 201);
      assert.equal(res.body.supersedes_id, x.id);
      assert.equal(res.body.start_date, '2026-12-10');
      const d = await detail(emp.id);
      assert.equal(d.exposures.length, 2);
      assert.equal(d.exposures.find((e) => e.id === x.id).superseded_by, res.body.id);
      const o = d.obligations[0];
      assert.equal(o.due_on, '2026-12-10');
      assert.equal(o.blocking, false, 'the activity starts in the future');
      const again = await hr('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'noise-85', start_date: '2026-12-11', correction_reason: 'x' });
      assert.equal(again.status, 409);
      assert.equal(again.body.error, 'exposure_superseded');
      // A correction may change the occasion.
      const occ = await hr('POST', `/api/exposures/${res.body.id}/correct`, { occasion_code: 'wet-work-4h', start_date: '2026-12-10', correction_reason: 'Falscher Anlass' });
      assert.equal(occ.status, 201);
      assert.deepEqual((await detail(emp.id)).obligations.map((ob) => ob.occasion_code), ['wet-work-4h']);
      await verifyOk();
    });

    test('an exposure entered for the wrong person is voided', async () => {
      const { emp, x } = await newStarter('X2');
      assert.equal((await hr('POST', `/api/exposures/${x.id}/void`, {})).status, 400);
      const res = await hr('POST', `/api/exposures/${x.id}/void`, { reason: 'Falsche Person' });
      assert.equal(res.status, 201);
      const d = await detail(emp.id);
      assert.equal(d.obligations.length, 0);
      assert.equal(d.exposures[0].voided, true);
      assert.equal((await hr('POST', `/api/exposures/${x.id}/void`, { reason: 'x' })).status, 409);
      // A new exposure of the same occasion is no longer "exposure_exists".
      assert.equal((await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-15' })).status, 201);
      await verifyOk();
    });

    test('an ended exposure is reopened with reason', async () => {
      const { emp, x } = await newStarter('X3');
      await hr('POST', `/api/exposures/${x.id}/end`, { end_date: '2026-11-20' });
      assert.equal((await obligation(emp.id, 'noise-85')).status, 'ended');
      assert.equal((await hr('POST', `/api/exposures/${x.id}/reopen`, {})).status, 400);
      const res = await hr('POST', `/api/exposures/${x.id}/reopen`, { reason: 'Ende falsch erfasst' });
      assert.equal(res.status, 200);
      assert.equal(res.body.end_date, null);
      assert.equal((await obligation(emp.id, 'noise-85')).blocking, true);
      const open = await hr('POST', `/api/exposures/${x.id}/reopen`, { reason: 'x' });
      assert.equal(open.status, 409);
      assert.equal(open.body.error, 'exposure_open');
      assert.equal((await auditRows(x.id)).at(0).action, 'exposure.reopen');
      await verifyOk();
    });

    test('undo an exit: exposures ended by the exit open again, others stay ended', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-X4', entry_date: '2020-01-01' });
      const n = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2020-01-01' })).body;
      const w = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'wet-work-4h', start_date: '2020-01-01' })).body;
      await hr('POST', `/api/exposures/${w.id}/end`, { end_date: '2025-01-01' });
      assert.equal((await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2026-11-30' })).status, 200);
      let d = await detail(emp.id);
      assert.equal(d.exposures.find((e) => e.id === n.id).end_date, '2026-11-30');
      assert.equal(d.exposures.find((e) => e.id === n.id).ended_by_exit, true);

      const noReason = await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: null });
      assert.equal(noReason.status, 400, 'a change of an existing exit needs a reason');
      assert.equal((await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: null, reason: 'Austritt bei falscher Person' })).status, 200);
      d = await detail(emp.id);
      assert.equal(d.employee.exit_date, null);
      assert.equal(d.exposures.find((e) => e.id === n.id).end_date, null);
      assert.equal(d.exposures.find((e) => e.id === w.id).end_date, '2025-01-01');
      assert.equal(d.obligations.find((o) => o.occasion_code === 'noise-85').status !== 'ended', true);
      await verifyOk();
    });

    test('move an exit: exposures ended by the exit follow the new date', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-X5', entry_date: '2020-01-01' });
      const n = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2020-01-01' })).body;
      await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2026-11-30' });
      assert.equal((await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2026-10-31', reason: 'Datum laut Kündigung' })).status, 200);
      let x = (await detail(emp.id)).exposures.find((e) => e.id === n.id);
      assert.equal(x.end_date, '2026-10-31');
      assert.equal((await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2027-03-31', reason: 'Verlängert' })).status, 200);
      x = (await detail(emp.id)).exposures.find((e) => e.id === n.id);
      assert.equal(x.end_date, '2027-03-31');
      await verifyOk();
    });

    test('an exit before the start of an open exposure gives 409', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-X6', entry_date: '2020-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2027-01-01' });
      const res = await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2026-12-31' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'exposure_after_exit');
    });

    test('re-hire: same record, exit cleared, old exposures stay ended, new exposures added (no 409)', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-R1', entry_date: '2015-01-01' });
      const old = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2015-01-01' })).body;
      await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2020-06-30' });
      // Before 0.5 the only way back was an exposure after the exit: 409.
      const blocked = await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-11-01' });
      assert.equal(blocked.status, 409);
      assert.equal((await hr('POST', `/api/employees/${emp.id}/rehire`, { rehire_date: '2020-06-30' })).status, 400, 'rehire after exit');
      assert.equal((await doc('POST', `/api/employees/${emp.id}/rehire`, { rehire_date: '2026-11-01' })).status, 403);
      const res = await hr('POST', `/api/employees/${emp.id}/rehire`, {
        rehire_date: '2026-11-01', exposures: [{ occasion_code: 'noise-85', start_date: '2026-11-01' }],
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.employee.exit_date, null);
      assert.equal(res.body.employee.entry_date, '2026-11-01');
      assert.equal(res.body.exposures.length, 1);
      const d = await detail(emp.id);
      assert.equal(d.exposures.find((e) => e.id === old.id).end_date, '2020-06-30');
      assert.equal(d.exposures.find((e) => e.id === old.id).ended_by_exit, false, 'a later exit does not touch the first episode');
      assert.equal(d.exposures.length, 2);
      const again = await hr('POST', `/api/employees/${emp.id}/rehire`, { rehire_date: '2026-11-02' });
      assert.equal(again.status, 409);
      assert.equal(again.body.error, 'not_exited');
      const row = (await auditRows(emp.id)).find((r) => r.action === 'employee.rehire');
      assert.deepEqual(row.payload.old, { entry_date: '2015-01-01', exit_date: '2020-06-30' });
      await verifyOk();
    });
  });

  // ------------------------------------------------------------ review R1, R4

  describe('re-hire after review 0.5', () => {
    test('an old exposure with an end after the exit does not continue into the new employment (review R1)', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-RV1', entry_date: '2024-01-01' });
      const x = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2024-01-01' })).body;
      assert.equal((await hr('POST', `/api/exposures/${x.id}/end`, { end_date: '2027-01-01' })).status, 200);
      await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2024-01-01' }));
      await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2025-01-01' }));
      assert.equal((await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2025-06-01' })).status, 200);
      const res = await hr('POST', `/api/employees/${emp.id}/rehire`, {
        rehire_date: '2026-12-01', exposures: [{ occasion_code: 'noise-85', start_date: '2026-12-01' }],
      });
      assert.equal(res.status, 200);
      const d = await detail(emp.id);
      assert.equal(d.exposures.find((e) => e.id === x.id).end_date, '2025-06-01', 'the old exposure ends at the old exit');
      const o = d.obligations.find((ob) => ob.occasion_code === 'noise-85');
      assert.equal(o.episode_start, '2026-12-01');
      assert.equal(o.blocking, true, 'the new employment needs its first Vorsorge');
      await verifyOk();
    });

    test('re-hire does not change superseded exposure rows (review R4)', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-RV4', entry_date: '2020-01-01' });
      const x = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2020-01-01' })).body;
      await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2025-06-01' });
      const c = (await hr('POST', `/api/exposures/${x.id}/correct`, {
        occasion_code: 'noise-85', start_date: '2020-01-01', end_date: '2025-06-01', note: 'Halle 2', correction_reason: 'Notiz',
      })).body;
      assert.equal(c.ended_by_exit, true);
      assert.equal((await hr('POST', `/api/employees/${emp.id}/rehire`, { rehire_date: '2026-11-01' })).status, 200);
      const d = await detail(emp.id);
      assert.equal(d.exposures.find((e) => e.id === x.id).ended_by_exit, true, 'the superseded row keeps its values');
      assert.equal(d.exposures.find((e) => e.id === c.id).ended_by_exit, false);
      assert.equal((await auditRows(x.id)).filter((r) => r.action === 'exposure.episode_closed').length, 0);
      await verifyOk();
    });
  });

  // ------------------------------------------------------------ purge with void and correction rows

  describe('retention purge with void and correction rows', () => {
    test('purge deletes voids and correction rows; verify stays ok', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-P1', entry_date: '2000-01-01' });
      const x = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2000-01-01' })).body;
      await hr('POST', `/api/exposures/${x.id}/correct`, { occasion_code: 'display-work', start_date: '2000-02-01', correction_reason: 'x' });
      const c1 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ occasion_code: 'display-work', performed_on: '2001-01-01' }))).body;
      await doc('POST', `/api/checks/${c1.id}/void`, { reason: 'x' });
      const o = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2002-01-01' })).body;
      const r = (await hr('POST', `/api/offers/${o.id}/response`, { response: 'declined', responded_on: '2002-01-02' })).body;
      await hr('POST', `/api/offers/${r.id}/correct`, { response: 'accepted', responded_on: '2002-01-02', correction_reason: 'x' });
      await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2005-01-01' });
      const res = await admin('POST', '/api/retention/purge', { dry_run: false });
      assert.equal(res.status, 200);
      assert.ok(res.body.purged.includes(emp.id));
      assert.equal((await hr('GET', `/api/employees/${emp.id}`)).status, 404);
      await verifyOk();
    });
  });

  describe('retention purge and a concurrent check (review R3)', () => {
    test('a check committed while the purge waits for the employee lock keeps the employee', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-P3', entry_date: '2000-01-01' });
      await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2000-01-01' });
      await hr('PATCH', `/api/employees/${emp.id}`, { exit_date: '2005-01-01' });
      const { rows: u } = await ctx.pool.query(`SELECT id FROM users WHERE username = 'doc'`);
      const tx = await ctx.pool.connect();
      let purge;
      try {
        await tx.query('BEGIN');
        // The check holds the employee lock (getEmployee FOR UPDATE) until COMMIT.
        await store.recordCheck(tx, u[0].id, emp.id, checkBody({ performed_on: '2026-12-01' }), TODAY);
        purge = admin('POST', '/api/retention/purge', { dry_run: false });
        // Wait until the purge waits for the lock on the employee row.
        for (let i = 0; i < 100; i++) {
          const { rows } = await ctx.pool.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%purge_expired%'`);
          if (rows.length) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        await tx.query('COMMIT');
      } finally {
        tx.release();
      }
      const res = await purge;
      assert.equal(res.status, 200);
      assert.equal(res.body.purged.includes(emp.id), false, 'the new check extends the retention period');
      const d = await hr('GET', `/api/employees/${emp.id}`);
      assert.equal(d.status, 200);
      assert.equal(d.body.checks.length, 1);
      await verifyOk();
    });
  });

  // ------------------------------------------------------------ engine input

  describe('engine input: only effective rows (contract interface)', () => {
    test('loadPlanningData drops voided and superseded exposures, voided checks, voided offers', async () => {
      const emp = await createEmployee(hr, { personnel_no: 'C-E1', entry_date: '2023-01-01' });
      const x1 = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'noise-85', start_date: '2023-01-01' })).body;
      const x2 = (await hr('POST', `/api/exposures/${x1.id}/correct`, { occasion_code: 'noise-85', start_date: '2023-02-01', correction_reason: 'x' })).body;
      const d1 = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'display-work', start_date: '2023-01-01' })).body;
      const w1 = (await hr('POST', `/api/employees/${emp.id}/exposures`, { occasion_code: 'wet-work-4h', start_date: '2023-01-01' })).body;
      await hr('POST', `/api/exposures/${w1.id}/void`, { reason: 'x' });
      const c1 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2023-02-01' }))).body;
      const c2 = (await doc('POST', `/api/employees/${emp.id}/checks`, checkBody({ performed_on: '2024-02-01' }))).body;
      await doc('POST', `/api/checks/${c2.id}/void`, { reason: 'x' });
      const o1 = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-01' })).body;
      const o2 = (await hr('POST', `/api/employees/${emp.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-11-02' })).body;
      await hr('POST', `/api/offers/${o2.id}/void`, { reason: 'x' });

      const data = await store.loadPlanningData(ctx.pool, emp.id);
      assert.deepEqual(data.exposures.get(emp.id).map((x) => x.id).sort(), [x2.id, d1.id].sort());
      assert.deepEqual(data.checks.get(emp.id).map((c) => c.id), [c1.id]);
      assert.deepEqual(data.offers.get(emp.id).map((o) => o.id), [o1.id]);
    });
  });

  // ------------------------------------------------------------ dashboard counts

  describe('dashboard counts with the 0.5 statuses', () => {
    test('offered is not overdue and counts in offers_pending; done counts nowhere', () => {
      const ob = (status, extra = {}) => ({ employee_id: 'e1', occasion_code: `c-${status}`, status, blocking: false, due_on: '2026-01-01', ...extra });
      const r = store.dashboardLists([ob('overdue'), ob('offered'), ob('done', { due_on: null }), ob('due_soon')], [{ employee_id: 'e2', occasion_code: 'x' }]);
      assert.deepEqual(r.overdue.map((o) => o.status), ['overdue']);
      assert.deepEqual(r.due_soon.map((o) => o.status), ['due_soon']);
      assert.deepEqual(r.offered.map((o) => o.status), ['offered']);
      assert.equal(r.offers_pending, 2);
      // A pending offer group of an `offered` obligation is not counted twice.
      assert.equal(store.dashboardLists([ob('offered')], [{ employee_id: 'e1', occasion_code: 'c-offered' }]).offers_pending, 1);
    });
  });
});
