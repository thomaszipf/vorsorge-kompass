// Integration test helpers. Each test file gets its own Postgres schema (search_path),
// so files run in parallel and never share rows.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { DEMO_PASSWORD, ensureDemoUsers, readJson, upsertCatalog } from '../src/catalog.js';
import { createPool, migrate } from '../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(here, 'fixtures');
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://ohs:ohs@127.0.0.1:21101/ohs_test';
export const TODAY = '2026-12-02';
export { DEMO_PASSWORD };

let counter = 0;

/**
 * Fresh schema + migrations + fixture catalog + demo users + app.
 * Returns {app, pool, schema, today(set), close()}.
 */
export async function setup(name, { today = TODAY, users = true, catalog = true } = {}) {
  const schema = `t_${name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_${process.pid}_${++counter}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();

  const pool = createPool(DATABASE_URL, { schema });
  await migrate(pool);
  if (catalog) await upsertCatalog(pool, await readJson(path.join(FIXTURES, 'occasions.json')));
  if (users) await ensureDemoUsers(pool);

  const clock = { today };
  const app = buildApp({ pool, now: () => clock.today, sessionSecret: 'test-secret' });
  await app.ready();

  return {
    app, pool, schema, clock,
    async close() {
      await app.close();
      await pool.end();
      const c = new pg.Client({ connectionString: DATABASE_URL });
      await c.connect();
      await c.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await c.end();
    },
  };
}

/** A pg client on the test schema, for direct SQL (tamper tests). */
export async function rawClient(schema) {
  const c = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  await c.connect();
  return c;
}

export async function login(app, username, password = DEMO_PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { username, password } });
  if (res.statusCode !== 200) throw new Error(`login ${username} failed: ${res.statusCode} ${res.body}`);
  const c = res.cookies.find((k) => k.name === 'ohs_session');
  return `ohs_session=${c.value}`;
}

/** Logs in all demo users. Returns {admin, hr, doc, audit} cookies. */
export async function loginAll(app) {
  const [admin, hr, doc, audit] = await Promise.all(['admin', 'hr', 'doc', 'audit'].map((u) => login(app, u)));
  return { admin, hr, doc, audit };
}

/** app.inject wrapper: api(app, cookie)('POST', '/api/x', body) → {status, body, raw}. */
export function api(app, cookie) {
  return async (method, url, payload) => {
    const res = await app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
    let body = null;
    try { body = res.body ? JSON.parse(res.body) : null; } catch { body = res.body; }
    return { status: res.statusCode, body, raw: res };
  };
}

export async function createEmployee(call, over = {}) {
  const res = await call('POST', '/api/employees', {
    personnel_no: `P-${Math.random().toString(36).slice(2, 8)}`,
    first_name: 'Test', last_name: 'Person', department: 'Produktion', entry_date: '2020-01-01', ...over,
  });
  if (res.status !== 201) throw new Error(`createEmployee: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
