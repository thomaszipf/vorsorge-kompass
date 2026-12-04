import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { api, createEmployee, login, loginAll, setup } from './helpers.js';

const ID = '00000000-0000-4000-8000-000000000000';
const ALL = ['admin', 'hr', 'physician', 'auditor'];

// Role matrix of spec section 5. `any` = every logged-in role.
const MATRIX = [
  ['GET', '/api/me', ALL],
  ['GET', '/api/dashboard', ALL],
  ['GET', '/api/occasions', ALL],
  ['GET', '/api/employees', ALL],
  ['POST', '/api/employees', ['hr', 'admin']],
  ['GET', `/api/employees/${ID}`, ALL],
  ['PATCH', `/api/employees/${ID}`, ['hr', 'admin']],
  ['POST', `/api/employees/${ID}/exposures`, ['hr', 'admin']],
  ['POST', `/api/exposures/${ID}/end`, ['hr', 'admin']],
  ['POST', `/api/employees/${ID}/offers`, ['hr', 'admin']],
  ['POST', `/api/offers/${ID}/response`, ['hr', 'physician', 'admin']],
  ['POST', `/api/employees/${ID}/checks`, ['physician']],
  ['POST', `/api/checks/${ID}/correct`, ['physician']],
  ['GET', '/api/plan', ALL],
  ['GET', `/api/employees/${ID}/record`, ['hr', 'auditor', 'admin']],
  ['GET', '/api/audit', ['auditor', 'admin']],
  ['GET', '/api/audit/verify', ['auditor', 'admin']],
  ['GET', '/api/retention', ['admin', 'auditor']],
  ['POST', `/api/employees/${ID}/legal-hold`, ['admin']],
  ['POST', '/api/retention/purge', ['admin']],
  ['GET', '/api/users', ['admin']],
  ['POST', '/api/users', ['admin']],
];
const USER_OF = { admin: 'admin', hr: 'hr', physician: 'doc', auditor: 'audit' };

describe('auth', () => {
  let ctx; let cookies;
  before(async () => {
    ctx = await setup('auth');
    cookies = await loginAll(ctx.app);
  });
  after(() => ctx.close());

  test('login sets an httpOnly SameSite=Strict cookie and returns the user', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/login', payload: { username: 'hr', password: 'demo1234!' } });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(Object.keys(body.user).sort(), ['display_name', 'id', 'role', 'username']);
    assert.equal(body.user.role, 'hr');
    assert.equal(body.user.display_name, 'Petra Personal');
    const c = res.cookies.find((k) => k.name === 'ohs_session');
    assert.ok(c.httpOnly);
    assert.equal(c.sameSite, 'Strict');
    assert.equal(c.maxAge, 8 * 3600);
    assert.doesNotMatch(res.body, /password/);
  });

  test('wrong password and unknown user give 401 with the error shape', async () => {
    for (const payload of [{ username: 'hr', password: 'wrong' }, { username: 'nobody', password: 'x' }]) {
      const res = await api(ctx.app)('POST', '/api/login', payload);
      assert.equal(res.status, 401);
      assert.equal(res.body.error, 'invalid_credentials');
      assert.equal(typeof res.body.message, 'string');
    }
  });

  test('login without fields gives 400', async () => {
    const res = await api(ctx.app)('POST', '/api/login', {});
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'validation_error');
  });

  test('GET /api/me returns the user', async () => {
    const res = await api(ctx.app, cookies.doc)('GET', '/api/me');
    assert.equal(res.status, 200);
    assert.equal(res.body.user.username, 'doc');
    assert.equal(res.body.user.role, 'physician');
  });

  test('a forged or unsigned cookie gives 401', async () => {
    const value = cookies.hr.split('=')[1];
    const unsigned = value.split('.')[0];
    for (const cookie of [`ohs_session=${unsigned}`, `ohs_session=${unsigned}.forged`, 'ohs_session=garbage']) {
      const res = await api(ctx.app, cookie)('GET', '/api/me');
      assert.equal(res.status, 401);
    }
  });

  test('logout ends the session (204), the cookie no longer works', async () => {
    const c = await login(ctx.app, 'hr');
    const res = await api(ctx.app, c)('POST', '/api/logout');
    assert.equal(res.status, 204);
    assert.equal((await api(ctx.app, c)('GET', '/api/me')).status, 401);
    assert.equal((await api(ctx.app)('POST', '/api/logout')).status, 204);
  });

  test('an expired session gives 401', async () => {
    const c = await login(ctx.app, 'audit');
    await ctx.pool.query(`UPDATE sessions SET expires_at = now() - interval '1 minute'`);
    assert.equal((await api(ctx.app, c)('GET', '/api/me')).status, 401);
    cookies = await loginAll(ctx.app);
  });

  test('an inactive user cannot log in', async () => {
    const admin = api(ctx.app, cookies.admin);
    const res = await admin('POST', '/api/users', { username: 'gone', display_name: 'Gone', role: 'hr', password: 'secret123' });
    assert.equal(res.status, 201);
    await ctx.pool.query(`UPDATE users SET active = false WHERE username = 'gone'`);
    assert.equal((await api(ctx.app)('POST', '/api/login', { username: 'gone', password: 'secret123' })).status, 401);
  });

  test('GET /api/health needs no login', async () => {
    const res = await api(ctx.app)('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, db: true });
  });

  test('unknown /api path gives 404 in the error shape', async () => {
    const res = await api(ctx.app, cookies.admin)('GET', '/api/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'not_found');
  });

  test('every guarded endpoint gives 401 without a cookie', async () => {
    for (const [method, url] of MATRIX) {
      const res = await api(ctx.app)(method, url, method === 'GET' ? undefined : {});
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(res.body.error, 'unauthorized');
      assert.ok(res.body.message);
    }
  });

  test('role matrix: roles not listed get 403, listed roles pass the guard', async () => {
    for (const role of ALL) {
      const call = api(ctx.app, cookies[USER_OF[role]]);
      for (const [method, url, allowed] of MATRIX) {
        // dry_run keeps the purge harmless; other bodies are invalid on purpose.
        const payload = method === 'GET' ? undefined : url.endsWith('/purge') ? { dry_run: true } : {};
        const res = await call(method, url, payload);
        if (allowed.includes(role)) {
          assert.ok(![401, 403].includes(res.status) && res.status < 500, `${role} ${method} ${url} got ${res.status}`);
        } else {
          assert.equal(res.status, 403, `${role} ${method} ${url} got ${res.status}`);
          assert.equal(res.body.error, 'forbidden');
        }
      }
    }
  });

  test('a user with an unknown role gets 403 everywhere', async () => {
    const hr = api(ctx.app, cookies.admin);
    await hr('POST', '/api/users', { username: 'weird', display_name: 'Weird', role: 'hr', password: 'secret123' });
    // Simulate a role from a future version: drop the CHECK constraint for this schema only.
    await ctx.pool.query('ALTER TABLE users DROP CONSTRAINT users_role_check');
    await ctx.pool.query(`UPDATE users SET role = 'janitor' WHERE username = 'weird'`);
    const c = await login(ctx.app, 'weird', 'secret123');
    for (const [method, url] of MATRIX) {
      const res = await api(ctx.app, c)(method, url, method === 'GET' ? undefined : {});
      assert.equal(res.status, 403, `${method} ${url}`);
    }
  });

  test('physician sees the plan but not the record (403), as the spec says', async () => {
    const emp = await createEmployee(api(ctx.app, cookies.hr));
    assert.equal((await api(ctx.app, cookies.doc)('GET', `/api/employees/${emp.id}`)).status, 200);
    assert.equal((await api(ctx.app, cookies.doc)('GET', `/api/employees/${emp.id}/record`)).status, 403);
  });
});
