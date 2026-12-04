// Data access and the write operations. Every write runs inside the caller's transaction
// and appends its audit row there.
import { appendAudit } from './audit.js';
import { badRequest, conflict, notFound } from './errors.js';
import { computeObligations, currentOffers, supersededIds } from './rules.js';

const EMPLOYEE_COLS = 'id, personnel_no, first_name, last_name, birth_date, department, entry_date, exit_date, legal_hold, created_at';

export function employeeOut(e) {
  return {
    id: e.id, personnel_no: e.personnel_no, first_name: e.first_name, last_name: e.last_name,
    birth_date: e.birth_date, department: e.department, entry_date: e.entry_date,
    exit_date: e.exit_date, legal_hold: e.legal_hold, created_at: e.created_at,
  };
}

// Pseudonymised audit: the audit log is never purged, so it must not hold personal data of
// the employee. Audit payloads identify an employee only by employee_id and personnel_no.
// Name fields are recorded as "changed/set", never with their values.
export const PERSONAL_FIELDS = ['first_name', 'last_name', 'birth_date'];

/** Audit snapshot of a new employee, without names and birth date. */
function employeeAudit(e) {
  return {
    employee_id: e.id,
    personnel_no: e.personnel_no,
    department: e.department,
    entry_date: e.entry_date,
    exit_date: e.exit_date,
    legal_hold: e.legal_hold,
    master_data_set: PERSONAL_FIELDS.filter((f) => e[f] != null && e[f] !== ''),
  };
}

function stripCreated(row) {
  const { created_at, ...rest } = row;
  return rest;
}

// ---------------------------------------------------------------- occasions

export async function latestOccasion(db, code) {
  const { rows } = await db.query(
    `SELECT * FROM occasions WHERE code = $1 AND active ORDER BY catalog_version DESC LIMIT 1`, [code]);
  return rows[0] ?? null;
}

export async function listOccasions(db) {
  const { rows } = await db.query(
    `SELECT * FROM occasions
     WHERE catalog_version = (SELECT max(catalog_version) FROM occasions) AND active
     ORDER BY kind, code`);
  return rows.map(occasionOut);
}

export function occasionOut(o) {
  return {
    id: o.id, code: o.code, catalog_version: o.catalog_version, title_de: o.title_de, kind: o.kind,
    legal_ref: o.legal_ref, first_before_start: o.first_before_start,
    first_followup_months: o.first_followup_months, followup_months: o.followup_months,
    post_exposure_offer: o.post_exposure_offer, post_exposure_months: o.post_exposure_months,
    retention_years: o.retention_years, source: o.source, active: o.active,
  };
}

// ---------------------------------------------------------------- reads

export async function getEmployee(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT ${EMPLOYEE_COLS} FROM employees WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw notFound('Die Person wurde nicht gefunden.');
  return rows[0];
}

const EXPOSURE_SQL = `
  SELECT x.id, x.employee_id, x.occasion_id, o.code AS occasion_code, o.title_de AS occasion_title,
         o.kind, o.post_exposure_offer, x.start_date, x.end_date, x.note, x.supersedes_id, x.correction_reason,
         x.ended_by_exit, v.reason AS void_reason, v.created_at AS voided_at, x.created_at
  FROM exposures x JOIN occasions o ON o.id = x.occasion_id LEFT JOIN exposure_voids v ON v.exposure_id = x.id`;
const CHECK_SQL = `
  SELECT c.id, c.employee_id, c.occasion_id, o.code AS occasion_code, o.title_de AS occasion_title,
         c.performed_on, c.physician_name, c.certificate_issued, c.next_due_on, c.supersedes_id,
         c.correction_reason, c.recorded_by, u.display_name AS recorded_by_name,
         v.reason AS void_reason, v.created_at AS voided_at, c.created_at
  FROM checks c JOIN occasions o ON o.id = c.occasion_id LEFT JOIN users u ON u.id = c.recorded_by
       LEFT JOIN check_voids v ON v.check_id = c.id`;
const OFFER_SQL = `
  SELECT f.id, f.employee_id, f.occasion_id, o.code AS occasion_code, o.title_de AS occasion_title,
         f.offered_on, f.response, f.responded_on, f.supersedes_id, f.correction_reason,
         v.reason AS void_reason, v.created_at AS voided_at, f.created_at
  FROM offers f JOIN occasions o ON o.id = f.occasion_id LEFT JOIN offer_voids v ON v.offer_id = f.id`;

const isVoid = (r) => r.void_reason != null;

/** Ids of rows that are voided, or that a voided row supersedes (directly or through a chain). */
export function voidedChainIds(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Set();
  for (const r of rows) {
    let cur = isVoid(r) ? r : null;
    while (cur && !out.has(cur.id)) {
      out.add(cur.id);
      cur = cur.supersedes_id ? byId.get(cur.supersedes_id) : null;
    }
  }
  return out;
}

/** Exposures that count: not voided, not superseded by a correction. */
export function effectiveExposures(rows) {
  const voided = voidedChainIds(rows);
  const superseded = new Set(rows.filter((r) => r.supersedes_id).map((r) => r.supersedes_id));
  return rows.filter((r) => !voided.has(r.id) && !superseded.has(r.id));
}

/** Checks the engine gets: voided chains removed; superseded checks stay (the engine skips them). */
export function engineChecks(rows) {
  const voided = voidedChainIds(rows);
  return rows.filter((r) => !voided.has(r.id));
}

/** Checks that count: not voided, not superseded. */
export function effectiveChecks(rows) {
  const superseded = new Set(rows.filter((r) => r.supersedes_id).map((r) => r.supersedes_id));
  return engineChecks(rows).filter((r) => !superseded.has(r.id));
}

/** Offer rows that count: not voided. (Each voided offer row has its own void row.) */
export function effectiveOffers(rows) {
  return rows.filter((r) => !isVoid(r));
}

function group(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.employee_id)) m.set(r.employee_id, []);
    m.get(r.employee_id).push(r);
  }
  return m;
}

/** All rows (with void and correction state), for one employee or for all. */
async function loadAllRows(db, employeeId = null) {
  const where = employeeId ? ' WHERE employee_id = $1' : '';
  const params = employeeId ? [employeeId] : [];
  const [emps, exps, chks, offs, occs] = await Promise.all([
    db.query(`SELECT ${EMPLOYEE_COLS} FROM employees${employeeId ? ' WHERE id = $1' : ''} ORDER BY last_name, first_name, personnel_no`, params),
    db.query(`${EXPOSURE_SQL}${where.replace('employee_id', 'x.employee_id')} ORDER BY x.start_date, x.created_at`, params),
    db.query(`${CHECK_SQL}${where.replace('employee_id', 'c.employee_id')} ORDER BY c.performed_on, c.created_at`, params),
    db.query(`${OFFER_SQL}${where.replace('employee_id', 'f.employee_id')} ORDER BY f.offered_on, f.created_at`, params),
    db.query('SELECT * FROM occasions'),
  ]);
  return { employees: emps.rows, exposures: exps.rows, checks: chks.rows, offers: offs.rows, occasions: occs.rows };
}

/** Planning input per employee (contract "engine input"): only effective rows. */
function planningFrom(all) {
  const exposures = new Map();
  for (const [id, rows] of group(all.exposures)) exposures.set(id, effectiveExposures(rows));
  const checks = new Map();
  for (const [id, rows] of group(all.checks)) checks.set(id, engineChecks(rows));
  return {
    employees: all.employees,
    exposures,
    checks,
    offers: group(effectiveOffers(all.offers)),
    occasions: all.occasions,
  };
}

/** Loads everything the planning engine needs, for one employee or for all. Only effective rows. */
export async function loadPlanningData(db, employeeId = null) {
  return planningFrom(await loadAllRows(db, employeeId));
}

export function obligationsFor(data, employee, today) {
  return computeObligations(
    employee,
    data.exposures.get(employee.id) ?? [],
    data.occasions,
    data.checks.get(employee.id) ?? [],
    data.offers.get(employee.id) ?? [],
    today,
  );
}

/** Pending offer groups (latest effective row = pending): [{employee_id, occasion_code}]. */
export function pendingOfferGroups(data) {
  const out = [];
  for (const rows of data.offers.values()) {
    for (const o of currentOffers(rows)) if (o.response === 'pending') out.push({ employee_id: o.employee_id, occasion_code: o.occasion_code });
  }
  return out;
}

/**
 * Dashboard lists. `offered` is not overdue. offers_pending = number of (employee, occasion)
 * pairs with an obligation in status `offered` or a pending offer group (no pair counts twice).
 */
export function dashboardLists(obligations, pendingGroups) {
  const key = (o) => `${o.employee_id}|${o.occasion_code}`;
  const offered = obligations.filter((o) => o.status === 'offered');
  const pending = new Set([...offered.map(key), ...pendingGroups.map(key)]);
  return {
    overdue: obligations.filter((o) => o.status === 'overdue'),
    due_soon: obligations.filter((o) => o.status === 'due_soon'),
    offered,
    offers_pending: pending.size,
  };
}

const supersededMap = (rows) => new Map(rows.filter((r) => r.supersedes_id).map((r) => [r.supersedes_id, r.id]));
const voidOut = (r) => ({ voided: isVoid(r), void_reason: r.void_reason ?? null, voided_at: r.voided_at ?? null });

export function decorateChecks(checks) {
  const byTarget = supersededMap(checks);
  return checks.map((c) => ({ ...c, superseded_by: byTarget.get(c.id) ?? null, ...voidOut(c) }));
}

export function decorateExposures(rows) {
  const byTarget = supersededMap(rows);
  return rows.map(({ kind, post_exposure_offer, ...x }) => ({ ...x, kind, superseded_by: byTarget.get(x.id) ?? null, ...voidOut(x) }));
}

export function decorateOffers(offers) {
  const latest = new Set(currentOffers(effectiveOffers(offers)).map((o) => o.id));
  const byTarget = supersededMap(offers);
  return offers.map((o) => ({ ...o, latest: latest.has(o.id), superseded_by: byTarget.get(o.id) ?? null, ...voidOut(o) }));
}

export async function employeeDetail(db, id, today) {
  const employee = await getEmployee(db, id);
  const all = await loadAllRows(db, id);
  const data = planningFrom(all);
  return {
    employee: employeeOut(employee),
    exposures: decorateExposures(all.exposures),
    obligations: obligationsFor(data, employee, today),
    checks: decorateChecks(all.checks),
    offers: decorateOffers(all.offers),
  };
}

export async function retentionUntil(db, employeeId) {
  const { rows } = await db.query('SELECT retention_until($1) AS d', [employeeId]);
  return rows[0]?.d ?? null;
}

// ---------------------------------------------------------------- writes

async function setCorrectionFlag(client, on) {
  await client.query(`SELECT set_config('ohs.correction', $1, true)`, [on ? 'on' : 'off']);
}

export async function createEmployee(client, actorId, e) {
  if (e.birth_date && e.birth_date > e.entry_date) throw badRequest('Das Geburtsdatum liegt nach dem Eintrittsdatum.');
  const exists = await client.query('SELECT 1 FROM employees WHERE personnel_no = $1', [e.personnel_no]);
  if (exists.rows.length) throw conflict('duplicate_personnel_no', 'Diese Personalnummer ist bereits vergeben.');
  const { rows } = await client.query(
    `INSERT INTO employees (personnel_no, first_name, last_name, birth_date, department, entry_date, exit_date, legal_hold)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${EMPLOYEE_COLS}`,
    [e.personnel_no, e.first_name, e.last_name, e.birth_date ?? null, e.department, e.entry_date,
      e.exit_date ?? null, e.legal_hold ?? false],
  );
  const emp = rows[0];
  await appendAudit(client, { actorId, action: 'employee.create', entity: 'employee', entityId: emp.id, payload: employeeAudit(emp) });
  return emp;
}

async function employeeExposures(client, employeeId) {
  const { rows } = await client.query(`${EXPOSURE_SQL} WHERE x.employee_id = $1 ORDER BY x.start_date, x.created_at`, [employeeId]);
  return rows;
}

/**
 * Applies a new exit date to the effective exposures:
 * - open exposures end at the exit (ended_by_exit);
 * - exposures that an earlier exit ended follow the new exit, or open again when the exit is removed.
 * An exposure that starts after the new exit gives 409.
 */
async function applyExit(client, actorId, emp, exitDate, reason) {
  const exps = effectiveExposures(await employeeExposures(client, emp.id));
  const affected = exps.filter((x) => x.end_date == null || x.ended_by_exit);
  if (exitDate) {
    const late = affected.find((x) => x.start_date > exitDate);
    if (late) {
      throw conflict('exposure_after_exit',
        'Eine Tätigkeit beginnt nach dem Austrittsdatum. Korrigieren oder stornieren Sie zuerst diese Tätigkeit.');
    }
  }
  for (const x of affected) {
    if (!exitDate) {
      await client.query('UPDATE exposures SET end_date = NULL, ended_by_exit = false WHERE id = $1', [x.id]);
      await appendAudit(client, {
        actorId, action: 'exposure.reopen', entity: 'exposure', entityId: x.id,
        payload: { employee_id: emp.id, previous_end_date: x.end_date, reason: 'exit_undone', exit_reason: reason ?? null },
      });
    } else if (x.end_date !== exitDate) {
      await client.query('UPDATE exposures SET end_date = $2, ended_by_exit = true WHERE id = $1', [x.id, exitDate]);
      await appendAudit(client, {
        actorId, action: 'exposure.end', entity: 'exposure', entityId: x.id,
        payload: { employee_id: emp.id, end_date: exitDate, ended_by_exit: true, reason: x.end_date == null ? 'exit' : 'exit_moved' },
      });
    }
  }
}

export async function updateEmployee(client, actorId, id, changes) {
  const old = await getEmployee(client, id, { forUpdate: true });
  const next = { department: old.department, exit_date: old.exit_date };
  if ('department' in changes) next.department = changes.department;
  if ('exit_date' in changes) next.exit_date = changes.exit_date;
  if (next.exit_date && next.exit_date < old.entry_date) throw badRequest('Das Austrittsdatum liegt vor dem Eintrittsdatum.');
  const exitChanged = next.exit_date !== old.exit_date;
  if (exitChanged && old.exit_date && !changes.reason) {
    throw badRequest('Bitte geben Sie eine Begründung an, wenn Sie ein Austrittsdatum ändern oder zurücknehmen.');
  }
  const { rows } = await client.query(
    `UPDATE employees SET department = $2, exit_date = $3 WHERE id = $1 RETURNING ${EMPLOYEE_COLS}`,
    [id, next.department, next.exit_date]);
  const emp = rows[0];
  await appendAudit(client, {
    actorId, action: 'employee.update', entity: 'employee', entityId: id,
    payload: {
      employee_id: id,
      personnel_no: emp.personnel_no,
      changed_fields: ['department', 'exit_date'].filter((f) => old[f] !== emp[f]),
      old: { department: old.department, exit_date: old.exit_date },
      new: { department: emp.department, exit_date: emp.exit_date },
      ...(changes.reason ? { reason: changes.reason } : {}),
    },
  });
  if (exitChanged) await applyExit(client, actorId, emp, emp.exit_date, changes.reason);
  return emp;
}

/** Correction of master data (HR, admin). Names and birth date never go into the audit payload. */
export async function correctEmployee(client, actorId, id, changes, reason) {
  const old = await getEmployee(client, id, { forUpdate: true });
  const fields = ['personnel_no', 'first_name', 'last_name', 'birth_date', 'entry_date'];
  const next = Object.fromEntries(fields.map((f) => [f, f in changes ? changes[f] : old[f]]));
  const changed = fields.filter((f) => next[f] !== old[f]);
  if (!changed.length) throw badRequest('Die Angaben entsprechen den gespeicherten Stammdaten.');
  if (next.birth_date && next.birth_date > next.entry_date) throw badRequest('Das Geburtsdatum liegt nach dem Eintrittsdatum.');
  if (old.exit_date && next.entry_date > old.exit_date) throw badRequest('Das Eintrittsdatum liegt nach dem Austrittsdatum.');
  if (changed.includes('personnel_no')) {
    const dup = await client.query('SELECT 1 FROM employees WHERE personnel_no = $1 AND id <> $2', [next.personnel_no, id]);
    if (dup.rows.length) throw conflict('duplicate_personnel_no', 'Diese Personalnummer ist bereits vergeben.');
  }
  await setCorrectionFlag(client, true);
  const { rows } = await client.query(
    `UPDATE employees SET personnel_no = $2, first_name = $3, last_name = $4, birth_date = $5, entry_date = $6
     WHERE id = $1 RETURNING ${EMPLOYEE_COLS}`,
    [id, next.personnel_no, next.first_name, next.last_name, next.birth_date, next.entry_date]);
  await setCorrectionFlag(client, false);
  const plain = changed.filter((f) => !PERSONAL_FIELDS.includes(f));
  await appendAudit(client, {
    actorId, action: 'employee.correct', entity: 'employee', entityId: id,
    payload: {
      employee_id: id,
      personnel_no: next.personnel_no,
      changed_fields: changed,
      old: Object.fromEntries(plain.map((f) => [f, old[f]])),
      new: Object.fromEntries(plain.map((f) => [f, next[f]])),
      reason,
    },
  });
  return rows[0];
}

/**
 * Re-hire: the same record. The exit is cleared, entry_date becomes the re-hire date. The
 * exposures of the first employment stay ended and no longer follow a later exit.
 */
export async function rehireEmployee(client, actorId, id, { rehire_date, reason = null, exposures = [] }) {
  const old = await getEmployee(client, id, { forUpdate: true });
  if (!old.exit_date) throw conflict('not_exited', 'Die Person ist nicht ausgetreten. Eine Wiedereinstellung ist nicht möglich.');
  if (rehire_date <= old.exit_date) throw badRequest('Die Wiedereinstellung muss nach dem Austrittsdatum liegen.');
  await setCorrectionFlag(client, true);
  const { rows } = await client.query(
    `UPDATE employees SET exit_date = NULL, entry_date = $2 WHERE id = $1 RETURNING ${EMPLOYEE_COLS}`, [id, rehire_date]);
  await setCorrectionFlag(client, false);
  const emp = rows[0];
  await appendAudit(client, {
    actorId, action: 'employee.rehire', entity: 'employee', entityId: id,
    payload: {
      employee_id: id, personnel_no: emp.personnel_no,
      old: { entry_date: old.entry_date, exit_date: old.exit_date },
      new: { entry_date: emp.entry_date, exit_date: null },
      reason,
    },
  });
  // Only effective rows: superseded and voided rows keep their values (review R4).
  const effective = effectiveExposures(await employeeExposures(client, id));
  // An exposure whose stored end lies after the old exit ended at the exit (the planner caps
  // it there). Store that end now, or the old exposure would run on into the new employment
  // and merge with it (review R1).
  for (const x of effective.filter((r) => !r.ended_by_exit && r.end_date != null && r.end_date > old.exit_date)) {
    await client.query('UPDATE exposures SET end_date = $2 WHERE id = $1', [x.id, old.exit_date]);
    await appendAudit(client, {
      actorId, action: 'exposure.end', entity: 'exposure', entityId: x.id,
      payload: { employee_id: id, end_date: old.exit_date, ended_by_exit: false, previous_end_date: x.end_date, reason: 'rehire_cap_at_exit' },
    });
  }
  const ended = effective.filter((x) => x.ended_by_exit);
  for (const x of ended) {
    await client.query('UPDATE exposures SET ended_by_exit = false WHERE id = $1', [x.id]);
    await appendAudit(client, {
      actorId, action: 'exposure.episode_closed', entity: 'exposure', entityId: x.id,
      payload: { employee_id: id, end_date: x.end_date, reason: 'rehire' },
    });
  }
  const added = [];
  for (const x of exposures) added.push(await addExposure(client, actorId, id, x));
  return { employee: emp, exposures: added };
}

export async function setLegalHold(client, actorId, id, legalHold, reason) {
  await getEmployee(client, id, { forUpdate: true });
  const { rows } = await client.query(
    `UPDATE employees SET legal_hold = $2 WHERE id = $1 RETURNING ${EMPLOYEE_COLS}`, [id, legalHold]);
  await appendAudit(client, {
    actorId, action: 'employee.legal_hold', entity: 'employee', entityId: id,
    payload: { legal_hold: legalHold, reason },
  });
  return rows[0];
}

async function exposureOut(db, id) {
  const { rows } = await db.query(`${EXPOSURE_SQL} WHERE x.id = $1`, [id]);
  return decorateExposures(rows)[0];
}

/** Effective exposures of one employee with one occasion code (latest start first). */
async function exposuresForCode(client, employeeId, code) {
  return effectiveExposures(await employeeExposures(client, employeeId))
    .filter((x) => x.occasion_code === code)
    .sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0));
}

/**
 * Loads an exposure for a write. Lock order: employee first, then the rows (same order as
 * the exit), so two writes cannot deadlock. Refuses voided and superseded exposures.
 */
async function exposureForWrite(client, exposureId) {
  const { rows } = await client.query('SELECT employee_id FROM exposures WHERE id = $1', [exposureId]);
  if (!rows[0]) throw notFound('Die Tätigkeit wurde nicht gefunden.');
  const emp = await getEmployee(client, rows[0].employee_id, { forUpdate: true });
  const all = await employeeExposures(client, emp.id);
  const x = all.find((r) => r.id === exposureId);
  if (voidedChainIds(all).has(x.id)) throw conflict('exposure_voided', 'Diese Tätigkeit ist storniert.');
  if (all.some((r) => r.supersedes_id === x.id)) {
    throw conflict('exposure_superseded', 'Diese Tätigkeit wurde bereits korrigiert. Bearbeiten Sie den neuesten Eintrag.');
  }
  return { emp, x, all };
}

export async function addExposure(client, actorId, employeeId, { occasion_code, start_date, end_date = null, note = null }) {
  const emp = await getEmployee(client, employeeId, { forUpdate: true });
  const occ = await latestOccasion(client, occasion_code);
  if (!occ) throw badRequest('Diesen Anlass gibt es im Katalog nicht.', 'unknown_occasion');
  if (emp.exit_date && start_date > emp.exit_date) {
    throw conflict('employee_exited', 'Die Tätigkeit beginnt nach dem Austritt der Person.');
  }
  if (end_date && end_date < start_date) throw badRequest('Das Ende liegt vor dem Beginn.');
  const open = (await exposuresForCode(client, employeeId, occasion_code)).filter((x) => x.end_date == null);
  if (open.length && !end_date) {
    throw conflict('exposure_exists', 'Für diesen Anlass ist bereits eine laufende Tätigkeit erfasst.');
  }
  const { rows } = await client.query(
    `INSERT INTO exposures (employee_id, occasion_id, start_date, end_date, note)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`, [employeeId, occ.id, start_date, end_date, note]);
  const x = rows[0];
  await appendAudit(client, {
    actorId, action: 'exposure.create', entity: 'exposure', entityId: x.id,
    payload: { employee_id: employeeId, occasion_id: occ.id, occasion_code, start_date, end_date, note },
  });
  return exposureOut(client, x.id);
}

export async function endExposure(client, actorId, exposureId, endDate) {
  const { x } = await exposureForWrite(client, exposureId);
  if (x.end_date) throw conflict('exposure_ended', 'Diese Tätigkeit ist bereits beendet.');
  if (endDate < x.start_date) throw badRequest('Das Ende liegt vor dem Beginn der Tätigkeit.');
  await client.query('UPDATE exposures SET end_date = $2, ended_by_exit = false WHERE id = $1', [exposureId, endDate]);
  await appendAudit(client, {
    actorId, action: 'exposure.end', entity: 'exposure', entityId: exposureId,
    payload: { employee_id: x.employee_id, end_date: endDate, ended_by_exit: false },
  });
  return exposureOut(client, exposureId);
}

/** Reopens an ended exposure (its end was entered by mistake). Not for an exited employee. */
export async function reopenExposure(client, actorId, exposureId, reason) {
  const { emp, x, all } = await exposureForWrite(client, exposureId);
  if (!x.end_date) throw conflict('exposure_open', 'Diese Tätigkeit läuft noch.');
  if (emp.exit_date) {
    throw conflict('employee_exited', 'Die Person ist ausgetreten. Nehmen Sie zuerst den Austritt zurück.');
  }
  const open = effectiveExposures(all).filter((r) => r.occasion_code === x.occasion_code && r.end_date == null);
  if (open.length) throw conflict('exposure_exists', 'Für diesen Anlass ist bereits eine laufende Tätigkeit erfasst.');
  await client.query('UPDATE exposures SET end_date = NULL, ended_by_exit = false WHERE id = $1', [exposureId]);
  await appendAudit(client, {
    actorId, action: 'exposure.reopen', entity: 'exposure', entityId: exposureId,
    payload: { employee_id: x.employee_id, previous_end_date: x.end_date, reason },
  });
  return exposureOut(client, exposureId);
}

/** Correction of an exposure (start date, occasion, end, note): a new row that supersedes the old one. */
export async function correctExposure(client, actorId, exposureId, c) {
  const { emp, x, all } = await exposureForWrite(client, exposureId);
  const occ = await latestOccasion(client, c.occasion_code);
  if (!occ) throw badRequest('Diesen Anlass gibt es im Katalog nicht.', 'unknown_occasion');
  if (emp.exit_date && c.start_date > emp.exit_date) {
    throw conflict('employee_exited', 'Die Tätigkeit beginnt nach dem Austritt der Person.');
  }
  let endDate = c.end_date ?? null;
  let endedByExit = !!(x.ended_by_exit && endDate === x.end_date);
  if (!endDate && emp.exit_date) {
    endDate = emp.exit_date;
    endedByExit = true;
  }
  if (endDate && endDate < c.start_date) throw badRequest('Das Ende liegt vor dem Beginn.');
  if (!endDate) {
    const open = effectiveExposures(all).filter((r) => r.id !== x.id && r.occasion_code === c.occasion_code && r.end_date == null);
    if (open.length) throw conflict('exposure_exists', 'Für diesen Anlass ist bereits eine laufende Tätigkeit erfasst.');
  }
  const { rows } = await client.query(
    `INSERT INTO exposures (employee_id, occasion_id, start_date, end_date, note, supersedes_id, correction_reason, ended_by_exit)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [emp.id, occ.id, c.start_date, endDate, c.note ?? null, x.id, c.correction_reason, endedByExit]);
  const id = rows[0].id;
  await appendAudit(client, {
    actorId, action: 'exposure.correct', entity: 'exposure', entityId: id,
    payload: {
      employee_id: emp.id, occasion_id: occ.id, occasion_code: c.occasion_code, start_date: c.start_date,
      end_date: endDate, note: c.note ?? null, ended_by_exit: endedByExit, supersedes_id: x.id, correction_reason: c.correction_reason,
    },
  });
  return exposureOut(client, id);
}

/** Void of an exposure that never existed (wrong person). */
export async function voidExposure(client, actorId, exposureId, reason) {
  const { x } = await exposureForWrite(client, exposureId);
  const { rows } = await client.query(
    `INSERT INTO exposure_voids (exposure_id, reason, voided_by) VALUES ($1, $2, $3) RETURNING *`, [x.id, reason, actorId]);
  await appendAudit(client, {
    actorId, action: 'exposure.void', entity: 'exposure_void', entityId: rows[0].id,
    payload: { exposure_id: x.id, employee_id: x.employee_id, occasion_id: x.occasion_id, reason },
  });
  return rows[0];
}

async function offerOut(db, id) {
  const { rows } = await db.query(`${OFFER_SQL} WHERE f.id = $1`, [id]);
  return rows[0];
}

export async function createOffer(client, actorId, employeeId, { occasion_code, offered_on }, today) {
  if (today && offered_on > today) throw badRequest('Das Angebotsdatum liegt in der Zukunft.', 'offered_in_future');
  const emp = await getEmployee(client, employeeId, { forUpdate: true });
  const exps = await exposuresForCode(client, employeeId, occasion_code);
  if (!exps.length) throw conflict('no_exposure', 'Für diesen Anlass ist keine Tätigkeit der Person erfasst.');
  const occ = exps[0];
  // The exit ends every exposure, also one whose stored end lies later.
  const effEnd = (x) => (x.end_date && emp.exit_date ? (x.end_date < emp.exit_date ? x.end_date : emp.exit_date) : x.end_date ?? emp.exit_date);
  const allEnded = exps.every((x) => effEnd(x) && effEnd(x) <= today);
  if (!(occ.kind === 'offer' || (occ.post_exposure_offer && allEnded))) {
    throw conflict('offer_not_applicable', 'Für diesen Anlass ist kein Angebot vorgesehen (nur Angebotsvorsorge oder nachgehende Vorsorge).');
  }
  const dup = await client.query(
    `SELECT 1 FROM offers f WHERE f.employee_id = $1 AND f.occasion_id = $2 AND f.offered_on = $3
       AND NOT EXISTS (SELECT 1 FROM offer_voids v WHERE v.offer_id = f.id)`,
    [employeeId, occ.occasion_id, offered_on]);
  if (dup.rows.length) throw conflict('offer_exists', 'An diesem Tag ist für diesen Anlass bereits ein Angebot erfasst.');
  const { rows } = await client.query(
    `INSERT INTO offers (employee_id, occasion_id, offered_on, response) VALUES ($1, $2, $3, 'pending') RETURNING id`,
    [employeeId, occ.occasion_id, offered_on]);
  const id = rows[0].id;
  await appendAudit(client, {
    actorId, action: 'offer.create', entity: 'offer', entityId: id,
    payload: { employee_id: employeeId, occasion_id: occ.occasion_id, occasion_code, offered_on, response: 'pending' },
  });
  return offerOut(client, id);
}

/**
 * Loads an offer row and its group (employee, occasion, offered_on) for a write.
 * Returns {o, rows (effective rows of the group), latest}. Refuses a voided row.
 */
async function offerForWrite(client, offerId) {
  const { rows } = await client.query('SELECT employee_id FROM offers WHERE id = $1', [offerId]);
  if (!rows[0]) throw notFound('Das Angebot wurde nicht gefunden.');
  await getEmployee(client, rows[0].employee_id, { forUpdate: true });
  const o = await offerOut(client, offerId);
  if (isVoid(o)) throw conflict('offer_voided', 'Dieses Angebot ist storniert.');
  const grp = await client.query(
    `${OFFER_SQL} WHERE f.employee_id = $1 AND f.occasion_id = $2 AND f.offered_on = $3 ORDER BY f.created_at`,
    [o.employee_id, o.occasion_id, o.offered_on]);
  const eff = effectiveOffers(grp.rows);
  return { o, rows: eff, latest: currentOffers(eff)[0] };
}

function validateResponseDates(o, responded_on, today) {
  if (today && responded_on > today) throw badRequest('Das Antwortdatum liegt in der Zukunft.', 'responded_in_future');
  if (responded_on < o.offered_on) throw badRequest('Die Antwort liegt vor dem Angebotsdatum.');
}

export async function respondOffer(client, actorId, offerId, { response, responded_on }, today = null) {
  const { o, latest } = await offerForWrite(client, offerId);
  if (latest.response !== 'pending') throw conflict('offer_answered', 'Dieses Angebot ist bereits beantwortet.');
  validateResponseDates(o, responded_on, today);
  const ins = await client.query(
    `INSERT INTO offers (employee_id, occasion_id, offered_on, response, responded_on)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [o.employee_id, o.occasion_id, o.offered_on, response, responded_on]);
  const id = ins.rows[0].id;
  const out = await offerOut(client, id);
  await appendAudit(client, {
    actorId, action: 'offer.response', entity: 'offer', entityId: id,
    payload: { employee_id: o.employee_id, occasion_id: o.occasion_id, occasion_code: out.occasion_code, offered_on: o.offered_on, response, responded_on, responds_to: offerId },
  });
  return out;
}

/** Correction of a recorded response: a new row that supersedes the latest answer. */
export async function correctOfferResponse(client, actorId, offerId, { response, responded_on, correction_reason }, today) {
  const { o, latest } = await offerForWrite(client, offerId);
  if (latest.id !== o.id) throw conflict('offer_not_latest', 'Korrigieren Sie den neuesten Eintrag dieses Angebots.');
  if (o.response === 'pending') throw conflict('offer_not_answered', 'Dieses Angebot hat noch keine Antwort. Erfassen Sie die Antwort.');
  validateResponseDates(o, responded_on, today);
  const ins = await client.query(
    `INSERT INTO offers (employee_id, occasion_id, offered_on, response, responded_on, supersedes_id, correction_reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [o.employee_id, o.occasion_id, o.offered_on, response, responded_on, o.id, correction_reason]);
  const id = ins.rows[0].id;
  await appendAudit(client, {
    actorId, action: 'offer.correct', entity: 'offer', entityId: id,
    payload: {
      employee_id: o.employee_id, occasion_id: o.occasion_id, occasion_code: o.occasion_code, offered_on: o.offered_on,
      response, responded_on, supersedes_id: o.id, correction_reason,
    },
  });
  return offerOut(client, id);
}

/**
 * Void of an offer row. Only the latest row of a group: a pending row voids the whole offer
 * (it was never made); an answer row voids that answer and the answers it corrects, so the
 * offer is open again.
 */
export async function voidOffer(client, actorId, offerId, reason) {
  const { o, rows, latest } = await offerForWrite(client, offerId);
  if (latest.id !== o.id) throw conflict('offer_not_latest', 'Stornieren Sie den neuesten Eintrag dieses Angebots.');
  let targets;
  if (o.response === 'pending') {
    targets = rows;
  } else {
    const byId = new Map(rows.map((r) => [r.id, r]));
    targets = [];
    for (let cur = o; cur; cur = cur.supersedes_id ? byId.get(cur.supersedes_id) : null) targets.push(cur);
  }
  const voids = [];
  for (const t of targets) {
    const ins = await client.query(
      'INSERT INTO offer_voids (offer_id, reason, voided_by) VALUES ($1, $2, $3) RETURNING *', [t.id, reason, actorId]);
    voids.push(ins.rows[0]);
    await appendAudit(client, {
      actorId, action: 'offer.void', entity: 'offer_void', entityId: ins.rows[0].id,
      payload: { offer_id: t.id, employee_id: o.employee_id, occasion_id: o.occasion_id, offered_on: o.offered_on, reason },
    });
  }
  return { voided_offer_ids: targets.map((t) => t.id), voids };
}

async function checkOut(db, id) {
  const { rows } = await db.query(`${CHECK_SQL} WHERE c.id = $1`, [id]);
  return rows[0];
}

function validateCheck(c, today) {
  if (c.performed_on > today) throw badRequest('Das Datum der Vorsorge liegt in der Zukunft.', 'performed_in_future');
  if (c.next_due_on && c.next_due_on <= c.performed_on) {
    throw badRequest('Der nächste Termin muss nach dem Datum der Vorsorge liegen.');
  }
}

async function employeeChecks(client, employeeId) {
  const { rows } = await client.query(`${CHECK_SQL} WHERE c.employee_id = $1 ORDER BY c.performed_on, c.created_at`, [employeeId]);
  return rows;
}

export async function recordCheck(client, actorId, employeeId, c, today, { supersedes = null, reason = null } = {}) {
  validateCheck(c, today);
  await getEmployee(client, employeeId, { forUpdate: true });
  const exps = await exposuresForCode(client, employeeId, c.occasion_code);
  if (!exps.length) throw conflict('no_exposure', 'Für diesen Anlass ist keine Tätigkeit der Person erfasst.');
  const same = effectiveChecks(await employeeChecks(client, employeeId))
    .filter((k) => k.id !== supersedes && k.occasion_code === c.occasion_code && k.performed_on === c.performed_on);
  if (same.length) {
    throw conflict('check_exists', 'Für diesen Anlass ist an diesem Tag bereits eine Vorsorge erfasst. Korrigieren Sie den vorhandenen Eintrag.');
  }
  const { rows } = await client.query(
    `INSERT INTO checks (employee_id, occasion_id, performed_on, physician_name, certificate_issued, next_due_on,
                         supersedes_id, correction_reason, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [employeeId, exps[0].occasion_id, c.performed_on, c.physician_name, c.certificate_issued,
      c.next_due_on ?? null, supersedes, reason, actorId]);
  const id = rows[0].id;
  await appendAudit(client, {
    actorId, action: supersedes ? 'check.correct' : 'check.create', entity: 'check', entityId: id,
    payload: {
      employee_id: employeeId, occasion_id: exps[0].occasion_id, occasion_code: c.occasion_code, performed_on: c.performed_on,
      physician_name: c.physician_name, certificate_issued: c.certificate_issued,
      next_due_on: c.next_due_on ?? null,
      ...(supersedes ? { supersedes_id: supersedes, correction_reason: reason } : {}),
    },
  });
  return checkOut(client, id);
}

/** Loads a check for a correction or a void; refuses voided and superseded checks. */
async function checkForWrite(client, checkId) {
  const { rows } = await client.query('SELECT employee_id FROM checks WHERE id = $1', [checkId]);
  if (!rows[0]) throw notFound('Die Vorsorge wurde nicht gefunden.');
  // Lock the employee first, so two corrections of one check are serialised.
  await getEmployee(client, rows[0].employee_id, { forUpdate: true });
  const all = await employeeChecks(client, rows[0].employee_id);
  const orig = all.find((k) => k.id === checkId);
  if (voidedChainIds(all).has(checkId)) throw conflict('check_voided', 'Diese Vorsorge ist storniert.');
  if (all.some((k) => k.supersedes_id === checkId)) {
    throw conflict('check_superseded', 'Diese Vorsorge wurde bereits korrigiert. Bearbeiten Sie den neuesten Eintrag.');
  }
  return orig;
}

export async function correctCheck(client, actorId, checkId, c, today) {
  const orig = await checkForWrite(client, checkId);
  return recordCheck(client, actorId, orig.employee_id, c, today, { supersedes: checkId, reason: c.correction_reason });
}

/** Void of a check (wrong person, never took place). The check and the checks it corrects leave planning. */
export async function voidCheck(client, actorId, checkId, reason) {
  const orig = await checkForWrite(client, checkId);
  const { rows } = await client.query(
    'INSERT INTO check_voids (check_id, reason, voided_by) VALUES ($1, $2, $3) RETURNING *', [checkId, reason, actorId]);
  await appendAudit(client, {
    actorId, action: 'check.void', entity: 'check_void', entityId: rows[0].id,
    payload: { check_id: checkId, employee_id: orig.employee_id, occasion_id: orig.occasion_id, performed_on: orig.performed_on, reason },
  });
  return rows[0];
}
export async function createUser(client, actorId, { username, display_name, role, password_hash }) {
  const dup = await client.query('SELECT 1 FROM users WHERE username = $1', [username]);
  if (dup.rows.length) throw conflict('duplicate_username', 'Dieser Benutzername ist bereits vergeben.');
  const { rows } = await client.query(
    `INSERT INTO users (username, display_name, role, password_hash) VALUES ($1, $2, $3, $4)
     RETURNING id, username, display_name, role, active, created_at`,
    [username, display_name, role, password_hash]);
  const u = rows[0];
  await appendAudit(client, {
    actorId, action: 'user.create', entity: 'user', entityId: u.id,
    payload: { username, display_name, role },
  });
  return u;
}

/** All audit rows that concern one employee and its records. */
export async function auditForEmployee(db, employeeId) {
  const { rows } = await db.query(
    `SELECT a.*, u.username AS actor_username FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.entity_id = $1
        OR a.payload->>'employee_id' = $1::text
        OR a.entity_id IN (SELECT id FROM exposures WHERE employee_id = $1)
        OR a.entity_id IN (SELECT id FROM offers WHERE employee_id = $1)
        OR a.entity_id IN (SELECT id FROM checks WHERE employee_id = $1)
     ORDER BY a.seq`, [employeeId]);
  return rows;
}

export { supersededIds, stripCreated };
