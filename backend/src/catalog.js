// Catalog upsert (spec section 4) and demo seed (spec section 8, plan.md format).
import fs from 'node:fs/promises';
import { appendAudit } from './audit.js';
import { hashPassword } from './auth.js';
import { withTx } from './db.js';
import { addDays } from './rules.js';
import * as store from './store.js';

const KINDS = ['mandatory', 'offer', 'wish'];

export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

const MONTH_FIELDS = ['first_followup_months', 'followup_months', 'post_exposure_months'];

export function validateCatalog(cat) {
  if (!cat || typeof cat.catalog_version !== 'string' || !Array.isArray(cat.occasions)) {
    throw new Error('catalog: catalog_version and occasions[] are required');
  }
  const seen = new Set();
  for (const o of cat.occasions) {
    if (!o.code || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.code)) throw new Error(`catalog: invalid code ${o.code}`);
    if (seen.has(o.code)) throw new Error(`catalog: duplicate code ${o.code}`);
    seen.add(o.code);
    if (!KINDS.includes(o.kind)) throw new Error(`catalog ${o.code}: invalid kind ${o.kind}`);
    for (const f of ['title_de', 'legal_ref', 'source']) {
      if (typeof o[f] !== 'string' || !o[f]) throw new Error(`catalog ${o.code}: ${f} is required`);
    }
    for (const f of MONTH_FIELDS) {
      const v = o[f];
      if (v != null && !(Number.isInteger(v) && v >= 1 && v <= 600)) throw new Error(`catalog ${o.code}: ${f} must be null or 1..600 months`);
    }
    const r = o.retention_years;
    if (r != null && !(Number.isInteger(r) && r >= 1 && r <= 100)) throw new Error(`catalog ${o.code}: retention_years must be 1..100`);
  }
}

/** Rule fields of an occasion row, in the order of the table. Also the audit and verify shape. */
export const OCCASION_FIELDS = ['code', 'catalog_version', 'title_de', 'kind', 'legal_ref', 'first_before_start',
  'first_followup_months', 'followup_months', 'post_exposure_offer', 'post_exposure_months', 'retention_years',
  'source', 'active'];

function occasionRow(o, version) {
  return {
    code: o.code, catalog_version: version, title_de: o.title_de, kind: o.kind, legal_ref: o.legal_ref,
    first_before_start: !!o.first_before_start, first_followup_months: o.first_followup_months ?? null,
    followup_months: o.followup_months ?? null, post_exposure_offer: !!o.post_exposure_offer,
    post_exposure_months: o.post_exposure_months ?? null, retention_years: o.retention_years ?? 15,
    source: o.source, active: o.active ?? true,
  };
}

const auditItem = (r) => ({ id: r.id, ...Object.fromEntries(OCCASION_FIELDS.map((f) => [f, r[f]])) });

/**
 * Loads the catalog. Catalogue versions are immutable: an occasion that exists under the same
 * (code, catalog_version) with other values stops the load (and the start of the app). New
 * occasions are inserted; the audit row `catalog.load` carries their rule fields, so verify
 * can compare the occasions table. Returns the number of occasions in the file.
 */
export async function upsertCatalog(pool, cat) {
  validateCatalog(cat);
  return withTx(pool, async (client) => {
    // Once per database: occasions loaded before 0.5 have no rule fields in the audit log.
    const covered = await client.query(
      `SELECT 1 FROM audit_log WHERE action = 'catalog.baseline' OR (action = 'catalog.load' AND payload ? 'items') LIMIT 1`);
    if (!covered.rows.length) {
      const { rows } = await client.query('SELECT * FROM occasions ORDER BY catalog_version, code');
      if (rows.length) {
        await appendAudit(client, {
          action: 'catalog.baseline', entity: 'catalog',
          payload: { occasions: rows.length, items: rows.map(auditItem) },
        });
      }
    }
    const errors = [];
    const fresh = [];
    for (const o of cat.occasions) {
      const want = occasionRow(o, cat.catalog_version);
      const { rows } = await client.query('SELECT * FROM occasions WHERE code = $1 AND catalog_version = $2', [o.code, cat.catalog_version]);
      if (rows.length) {
        const diff = OCCASION_FIELDS.filter((f) => rows[0][f] !== want[f]);
        if (diff.length) errors.push(`${o.code} (${diff.join(', ')})`);
      } else {
        fresh.push(want);
      }
    }
    if (errors.length) {
      throw new Error(`catalog_version ${cat.catalog_version} is already loaded with other values for: ${errors.join('; ')}. `
        + 'A changed rule needs a new catalog_version.');
    }
    const inserted = [];
    for (const w of fresh) {
      const { rows } = await client.query(
        `INSERT INTO occasions (${OCCASION_FIELDS.join(', ')})
         VALUES (${OCCASION_FIELDS.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
        OCCASION_FIELDS.map((f) => w[f]));
      inserted.push(rows[0]);
    }
    if (inserted.length > 0) {
      await appendAudit(client, {
        action: 'catalog.load', entity: 'catalog',
        payload: { catalog_version: cat.catalog_version, occasions: cat.occasions.length, changed: inserted.length, items: inserted.map(auditItem) },
      });
    }
    return cat.occasions.length;
  });
}

export const DEMO_PASSWORD = 'demo1234!';
export const DEMO_USERS = [
  { username: 'admin', display_name: 'Ada Admin', role: 'admin' },
  { username: 'hr', display_name: 'Petra Personal', role: 'hr' },
  { username: 'doc', display_name: 'Dr. Anna Arbeitsmed', role: 'physician' },
  { username: 'audit', display_name: 'Udo Prüfer', role: 'auditor' },
];

export async function ensureDemoUsers(pool) {
  const hash = await hashPassword(DEMO_PASSWORD);
  for (const u of DEMO_USERS) {
    await withTx(pool, async (client) => {
      const { rows } = await client.query('SELECT 1 FROM users WHERE username = $1', [u.username]);
      if (!rows.length) await store.createUser(client, null, { ...u, password_hash: hash });
    });
  }
}

/** Loads the demo seed once (only when no employee exists). Offsets are days from today. */
export async function seedDemo(pool, seed, today) {
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM employees');
  if (rows[0].n > 0) return 0;
  const off = (n) => (n == null ? null : addDays(today, n));
  const { rows: docRows } = await pool.query(`SELECT id FROM users WHERE username = 'doc'`);
  const docId = docRows[0]?.id ?? null;
  return withTx(pool, async (client) => {
    for (const s of seed.employees ?? []) {
      const emp = await store.createEmployee(client, null, {
        personnel_no: s.personnel_no, first_name: s.first_name, last_name: s.last_name,
        birth_date: s.birth_date ?? null, department: s.department,
        entry_date: off(s.entry_offset_days ?? 0), legal_hold: false,
      });
      for (const x of s.exposures ?? []) {
        await store.addExposure(client, null, emp.id, {
          occasion_code: x.occasion_code, start_date: off(x.start_offset_days),
          end_date: off(x.end_offset_days), note: x.note ?? null,
        });
      }
      for (const c of s.checks ?? []) {
        await store.recordCheck(client, docId, emp.id, {
          occasion_code: c.occasion_code, performed_on: off(c.performed_offset_days),
          physician_name: c.physician_name ?? 'Dr. Anna Arbeitsmed',
          certificate_issued: c.certificate_issued ?? true, next_due_on: off(c.next_due_offset_days),
        }, today);
      }
      for (const o of s.offers ?? []) {
        const offered = off(o.offered_offset_days);
        const { rows: occ } = await client.query(
          `SELECT x.occasion_id FROM exposures x JOIN occasions oc ON oc.id = x.occasion_id
           WHERE x.employee_id = $1 AND oc.code = $2 ORDER BY x.start_date DESC LIMIT 1`, [emp.id, o.occasion_code]);
        if (!occ.length) throw new Error(`seed ${s.personnel_no}: offer for ${o.occasion_code} without exposure`);
        // Seed offers bypass the "offer applicable" rule; history may hold any offer.
        const ins = await client.query(
          `INSERT INTO offers (employee_id, occasion_id, offered_on, response) VALUES ($1, $2, $3, 'pending') RETURNING id`,
          [emp.id, occ[0].occasion_id, offered]);
        await appendAudit(client, {
          action: 'offer.create', entity: 'offer', entityId: ins.rows[0].id,
          payload: { employee_id: emp.id, occasion_id: occ[0].occasion_id, occasion_code: o.occasion_code, offered_on: offered, response: 'pending' },
        });
        if (o.response && o.response !== 'pending') {
          await store.respondOffer(client, null, ins.rows[0].id, {
            response: o.response, responded_on: off(o.responded_offset_days) ?? offered,
          });
        }
      }
      if (s.exit_offset_days != null) {
        await store.updateEmployee(client, null, emp.id, { exit_date: off(s.exit_offset_days) });
      }
      if (s.legal_hold) {
        await store.setLegalHold(client, null, emp.id, true, 'Demo: laufendes Verfahren');
      }
    }
    return (seed.employees ?? []).length;
  });
}
