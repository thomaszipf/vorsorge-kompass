import crypto from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);
const CHAIN_LOCK = 7_310_002;

/** Canonical JSON: keys sorted at every level, no whitespace, undefined keys dropped. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (value === undefined) return 'null';
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  }
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** hash = sha256(prev_hash || canonical_json({seq, at, actor_id, action, entity, entity_id, payload})) */
export function computeHash(prevHash, row) {
  const body = canonicalJson({
    seq: Number(row.seq),
    at: row.at instanceof Date ? row.at.toISOString() : row.at,
    actor_id: row.actor_id ?? null,
    action: row.action,
    entity: row.entity,
    entity_id: row.entity_id ?? null,
    payload: row.payload,
  });
  return crypto.createHash('sha256').update(prevHash + body, 'utf8').digest('hex');
}

/**
 * Appends one audit row inside the caller's transaction. The transaction-scoped advisory
 * lock serialises appends, so two concurrent writes cannot fork the chain; the lock is
 * released at COMMIT or ROLLBACK.
 */
export async function appendAudit(client, { actorId = null, action, entity, entityId = null, payload = {} }) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [CHAIN_LOCK]);
  const { rows } = await client.query('SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1');
  const prevHash = rows.length ? rows[0].hash : GENESIS_HASH;
  const seq = rows.length ? Number(rows[0].seq) + 1 : 1;
  // Millisecond precision, so the value survives the round trip through timestamptz.
  const at = new Date().toISOString();
  // Normalise the payload to plain JSON (as jsonb will store it).
  const cleanPayload = JSON.parse(JSON.stringify(payload ?? {}));
  const row = { seq, at, actor_id: actorId, action, entity, entity_id: entityId, payload: cleanPayload };
  const hash = computeHash(prevHash, row);
  await client.query(
    `INSERT INTO audit_log (seq, at, actor_id, action, entity, entity_id, payload, prev_hash, hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [seq, at, actorId, action, entity, entityId, JSON.stringify(cleanPayload), prevHash, hash],
  );
  return { ...row, prev_hash: prevHash, hash };
}

const AUDIT_SELECT = 'SELECT seq, at, actor_id, action, entity, entity_id, payload, prev_hash, hash FROM audit_log ORDER BY seq';

/** Recomputes the whole chain. Returns {ok, rows, first_bad_seq}. */
export async function verifyChain(db, auditRows = null) {
  const rows = auditRows ?? (await db.query(AUDIT_SELECT)).rows;
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    const recomputed = computeHash(expectedPrev, row);
    if (row.prev_hash !== expectedPrev || row.hash !== recomputed) {
      return { ok: false, rows: rows.length, first_bad_seq: Number(row.seq) };
    }
    expectedPrev = row.hash;
  }
  return { ok: true, rows: rows.length, first_bad_seq: null };
}

// ---------------------------------------------------------------- data cross-check
//
// The audit payloads of the write actions carry every stored field of the written row
// (or the changed fields). verifyData() replays them in seq order and compares the result
// with the current rows of employees, exposures, offers, checks, the three void tables and
// occasions (rule fields from catalog.load / catalog.baseline). Not compared: names and
// birth date of employees (they never go into the audit log) and created_at.

export const MAX_MISMATCHES = 50;

const OCCASION_DATA_FIELDS = ['code', 'catalog_version', 'title_de', 'kind', 'legal_ref', 'first_before_start',
  'first_followup_months', 'followup_months', 'post_exposure_offer', 'post_exposure_months', 'retention_years',
  'source', 'active'];

const DATA_FIELDS = {
  employee: ['personnel_no', 'department', 'entry_date', 'exit_date', 'legal_hold'],
  exposure: ['employee_id', 'occasion', 'start_date', 'end_date', 'note', 'supersedes_id', 'correction_reason', 'ended_by_exit'],
  offer: ['employee_id', 'occasion', 'offered_on', 'response', 'responded_on', 'supersedes_id', 'correction_reason'],
  check: ['employee_id', 'occasion', 'performed_on', 'physician_name', 'certificate_issued',
    'next_due_on', 'supersedes_id', 'correction_reason', 'recorded_by'],
  check_void: ['check_id', 'reason', 'voided_by'],
  offer_void: ['offer_id', 'reason', 'voided_by'],
  exposure_void: ['exposure_id', 'reason', 'voided_by'],
  occasion: OCCASION_DATA_FIELDS,
};

const DATA_SQL = {
  employee: 'SELECT id, personnel_no, department, entry_date, exit_date, legal_hold FROM employees',
  exposure: `SELECT x.id, x.employee_id, x.occasion_id, o.code AS occasion_code, x.start_date, x.end_date, x.note,
                    x.supersedes_id, x.correction_reason, x.ended_by_exit
             FROM exposures x LEFT JOIN occasions o ON o.id = x.occasion_id`,
  offer: `SELECT f.id, f.employee_id, f.occasion_id, o.code AS occasion_code, f.offered_on, f.response, f.responded_on,
                 f.supersedes_id, f.correction_reason
          FROM offers f LEFT JOIN occasions o ON o.id = f.occasion_id`,
  check: `SELECT c.id, c.employee_id, c.occasion_id, o.code AS occasion_code, c.performed_on, c.physician_name,
                 c.certificate_issued, c.next_due_on, c.supersedes_id, c.correction_reason, c.recorded_by
          FROM checks c LEFT JOIN occasions o ON o.id = c.occasion_id`,
  check_void: 'SELECT id, check_id, reason, voided_by FROM check_voids',
  offer_void: 'SELECT id, offer_id, reason, voided_by FROM offer_voids',
  exposure_void: 'SELECT id, exposure_id, reason, voided_by FROM exposure_voids',
  occasion: `SELECT id, ${OCCASION_DATA_FIELDS.join(', ')} FROM occasions`,
};

const pick = (p, keys) => Object.fromEntries(keys.map((k) => [k, p?.[k] ?? null]));
const EXPOSURE_KEYS = ['employee_id', 'occasion_id', 'occasion_code', 'start_date', 'end_date', 'note', 'supersedes_id', 'correction_reason'];
const OFFER_KEYS = ['employee_id', 'occasion_id', 'occasion_code', 'offered_on', 'response', 'responded_on', 'supersedes_id', 'correction_reason'];
// Fields of employees that employee.correct and employee.rehire may carry in `new` (no names).
const EMPLOYEE_REPLAY_KEYS = ['personnel_no', 'entry_date', 'exit_date'];
const VOID_KINDS = { 'check.void': ['check_void', 'check_id'], 'offer.void': ['offer_void', 'offer_id'], 'exposure.void': ['exposure_void', 'exposure_id'] };

/** Replays the audit rows into the expected state: {kind: Map(id → fields)}. */
export function expectedState(auditRows) {
  const state = Object.fromEntries(Object.keys(DATA_FIELDS).map((k) => [k, new Map()]));
  const purged = new Set();
  const setEnd = (id, end, byExit) => {
    const x = state.exposure.get(id);
    if (x) {
      x.end_date = end ?? null;
      x.ended_by_exit = byExit;
    }
  };
  for (const a of auditRows) {
    const p = a.payload ?? {};
    const id = a.entity_id;
    switch (a.action) {
      case 'employee.create':
        state.employee.set(id, pick(p, DATA_FIELDS.employee));
        break;
      case 'employee.update': {
        const e = state.employee.get(id);
        if (e) Object.assign(e, pick(p.new, ['department', 'exit_date']));
        break;
      }
      case 'employee.correct':
      case 'employee.rehire': {
        const e = state.employee.get(id);
        if (e && p.new) for (const k of EMPLOYEE_REPLAY_KEYS) if (k in p.new) e[k] = p.new[k];
        break;
      }
      case 'employee.legal_hold': {
        const e = state.employee.get(id);
        if (e) e.legal_hold = p.legal_hold ?? null;
        break;
      }
      case 'retention.purge':
        purged.add(id);
        state.employee.delete(id);
        for (const kind of ['exposure', 'offer', 'check', 'check_void', 'offer_void', 'exposure_void']) {
          for (const [k, v] of state[kind]) if (v.employee_id === id || v._employee_id === id) state[kind].delete(k);
        }
        break;
      case 'exposure.create':
      case 'exposure.correct':
        state.exposure.set(id, { ...pick(p, EXPOSURE_KEYS), ended_by_exit: p.ended_by_exit ?? false });
        break;
      case 'exposure.end':
        // Before 0.5 the payload has no ended_by_exit; the exit wrote reason 'exit'.
        setEnd(id, p.end_date, p.ended_by_exit ?? (p.reason === 'exit'));
        break;
      case 'exposure.reopen':
        setEnd(id, null, false);
        break;
      case 'exposure.episode_closed': {
        const x = state.exposure.get(id);
        if (x) x.ended_by_exit = false;
        break;
      }
      case 'offer.create':
      case 'offer.response':
      case 'offer.correct':
        state.offer.set(id, pick(p, OFFER_KEYS));
        break;
      case 'check.create':
      case 'check.correct':
        state.check.set(id, {
          ...pick(p, ['employee_id', 'occasion_id', 'occasion_code', 'performed_on', 'physician_name',
            'certificate_issued', 'next_due_on', 'supersedes_id', 'correction_reason']),
          recorded_by: a.actor_id ?? null,
        });
        break;
      case 'check.void':
      case 'offer.void':
      case 'exposure.void': {
        const [kind, ref] = VOID_KINDS[a.action];
        state[kind].set(id, { [ref]: p[ref] ?? null, reason: p.reason ?? null, voided_by: a.actor_id ?? null, _employee_id: p.employee_id });
        break;
      }
      case 'catalog.load':
      case 'catalog.baseline':
        for (const item of p.items ?? []) state.occasion.set(item.id, pick(item, OCCASION_DATA_FIELDS));
        break;
      default:
        break; // other actions do not change these tables
    }
  }
  return { state, purged };
}

const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

/** Names of the fields in which the current row differs from the expected one. */
function diffFields(kind, expected, row) {
  const out = [];
  for (const f of DATA_FIELDS[kind]) {
    if (f === 'occasion') {
      // Rows written before 2026-12-02 name the occasion only by its code.
      if (expected.occasion_id != null) {
        if (!same(expected.occasion_id, row.occasion_id)) out.push('occasion_id');
      } else if (!same(expected.occasion_code, row.occasion_code)) {
        out.push('occasion_code');
      }
    } else if (!same(expected[f], row[f])) {
      out.push(f);
    }
  }
  return out;
}

/**
 * Compares the current rows with the state that the audit rows describe.
 * Returns {data_ok, mismatch_count, mismatches:[{entity, entity_id, reason, fields?}]} (max 50).
 * reason: `fields_differ` (fields named), `no_audit_row` (row without a write in the log),
 * `row_missing` (the log has the row, the table does not, and no retention.purge covers it).
 */
export async function verifyData(db, auditRows) {
  const { state } = expectedState(auditRows);
  const mismatches = [];
  for (const kind of Object.keys(DATA_SQL)) {
    const { rows } = await db.query(DATA_SQL[kind]);
    const seen = new Set();
    for (const row of rows) {
      seen.add(row.id);
      const exp = state[kind].get(row.id);
      if (!exp) {
        mismatches.push({ entity: kind, entity_id: row.id, reason: 'no_audit_row' });
        continue;
      }
      const fields = diffFields(kind, exp, row);
      if (fields.length) mismatches.push({ entity: kind, entity_id: row.id, reason: 'fields_differ', fields });
    }
    for (const id of state[kind].keys()) {
      if (!seen.has(id)) mismatches.push({ entity: kind, entity_id: id, reason: 'row_missing' });
    }
  }
  return {
    data_ok: mismatches.length === 0,
    mismatch_count: mismatches.length,
    mismatches: mismatches.slice(0, MAX_MISMATCHES),
  };
}

/**
 * Chain check plus data cross-check on one consistent snapshot.
 * Returns {ok, rows, first_bad_seq, data_ok, mismatch_count, mismatches}.
 */
export async function verifyAll(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: auditRows } = await client.query(AUDIT_SELECT);
    const chain = await verifyChain(client, auditRows);
    const data = await verifyData(client, auditRows);
    await client.query('COMMIT');
    return { ...chain, ok: chain.ok && data.data_ok, ...data };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function formatAuditRow(row) {
  return {
    seq: Number(row.seq),
    at: row.at instanceof Date ? row.at.toISOString() : row.at,
    actor_id: row.actor_id,
    actor_username: row.actor_username ?? null,
    action: row.action,
    entity: row.entity,
    entity_id: row.entity_id,
    payload: row.payload,
    prev_hash: row.prev_hash,
    hash: row.hash,
  };
}
