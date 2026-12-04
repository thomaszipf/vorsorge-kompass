// API contract checks: health, 401 without session, 403 role matrix for write endpoints,
// and no key anywhere that looks like medical findings or a diagnosis.
// Makes no successful writes (the journeys own the data).
const { test, expect, request: pwRequest } = require('@playwright/test');
const { apiAs, json, employeeByNo } = require('./helpers');

const ZERO = '00000000-0000-4000-8000-000000000000';
const ROLES = { hr: 'hr', physician: 'doc', auditor: 'audit', admin: 'admin' };

test.describe('API contract', () => {
  const ctx = {};
  test.beforeAll(async () => {
    for (const [role, user] of Object.entries(ROLES)) ctx[role] = await apiAs(user);
    ctx.anon = await apiAs(null);
  });
  test.afterAll(async () => { for (const c of Object.values(ctx)) await c.dispose(); });

  test('health without session', async () => {
    expect(await json(await ctx.anon.get('/api/health'), 200)).toEqual({ ok: true, db: true });
  });

  test('401 without a session', async () => {
    const calls = [
      ['get', '/api/me'], ['get', '/api/dashboard'], ['get', '/api/employees'], ['get', '/api/plan'],
      ['get', '/api/occasions'], ['get', '/api/audit'], ['get', '/api/audit/verify'], ['get', '/api/retention'],
      ['post', '/api/employees', { personnel_no: 'X', first_name: 'X', last_name: 'X', department: 'X', entry_date: '2026-12-01' }],
      ['post', '/api/retention/purge', { dry_run: true }],
      ['post', `/api/employees/${ZERO}/checks`, {}],
    ];
    for (const [m, url, data] of calls) {
      const r = await ctx.anon[m](url, data ? { data } : undefined);
      expect(r.status(), `${m} ${url}`).toBe(401);
      const b = await r.json();
      expect(b.error, `${m} ${url}`).toBe('unauthorized');
      expect(typeof b.message).toBe('string');
    }
    // a forged cookie is no session
    const forged = await pwRequest.newContext({
      baseURL: process.env.BASE_URL || 'http://localhost:8080',
      extraHTTPHeaders: { cookie: `ohs_session=${ZERO}` },
    });
    expect((await forged.get('/api/me')).status()).toBe(401);
    await forged.dispose();
  });

  test('wrong password -> 401 invalid_credentials', async () => {
    const r = await ctx.anon.post('/api/login', { data: { username: 'admin', password: 'nope' } });
    expect(r.status()).toBe(401);
    expect((await r.json()).error).toBe('invalid_credentials');
  });

  test('403 role matrix for write endpoints', async () => {
    const p = await employeeByNo(ctx.hr, 'P-1008');
    const checkId = (await json(await ctx.hr.get(`/api/employees/${p.id}`), 200)).checks[0].id;
    const offerId = (await json(await ctx.hr.get(`/api/employees/${p.id}`), 200)).offers[0].id;
    const check = { occasion_code: 'display-work', performed_on: '2026-12-01', physician_name: 'X', certificate_issued: true };
    // [method, url, body, roles that must get 403]
    const matrix = [
      ['post', '/api/employees', { personnel_no: 'NOPE', first_name: 'X', last_name: 'X', department: 'X', entry_date: '2026-12-01' }, ['physician', 'auditor']],
      ['patch', `/api/employees/${p.id}`, { department: 'Hack' }, ['physician', 'auditor']],
      ['post', `/api/employees/${p.id}/exposures`, { occasion_code: 'noise-85', start_date: '2026-12-01' }, ['physician', 'auditor']],
      ['post', `/api/employees/${p.id}/offers`, { occasion_code: 'display-work', offered_on: '2026-12-01' }, ['physician', 'auditor']],
      ['post', `/api/offers/${offerId}/response`, { response: 'declined', responded_on: '2026-12-01' }, ['auditor']],
      ['post', `/api/employees/${p.id}/checks`, check, ['hr', 'auditor', 'admin']],
      ['post', `/api/checks/${checkId}/correct`, { ...check, correction_reason: 'x' }, ['hr', 'auditor', 'admin']],
      ['post', `/api/employees/${p.id}/legal-hold`, { legal_hold: true, reason: 'x' }, ['hr', 'physician', 'auditor']],
      ['post', '/api/retention/purge', { dry_run: true }, ['hr', 'physician', 'auditor']],
      ['post', '/api/users', { username: 'evil', display_name: 'E', role: 'admin', password: 'evil-pass-123' }, ['hr', 'physician', 'auditor']],
      ['get', '/api/users', null, ['hr', 'physician', 'auditor']],
      ['get', '/api/audit', null, ['hr', 'physician']],
      ['get', '/api/audit/verify', null, ['hr', 'physician']],
      ['get', '/api/retention', null, ['hr', 'physician']],
      ['get', `/api/employees/${p.id}/record`, null, ['physician']],
    ];
    for (const [m, url, data, roles] of matrix) {
      for (const role of roles) {
        const r = await ctx[role][m](url, data ? { data } : undefined);
        expect(r.status(), `${role} ${m.toUpperCase()} ${url}`).toBe(403);
        expect((await r.json()).error).toBe('forbidden');
      }
    }
    // nothing was written
    const d = await json(await ctx.hr.get(`/api/employees/${p.id}`), 200);
    expect(d.employee.department).not.toBe('Hack');
    expect(d.employee.legal_hold).toBe(false);
    const users = await json(await ctx.admin.get('/api/users'), 200);
    expect(users.items.find((u) => u.username === 'evil')).toBeUndefined();
  });

  test('allowed reads per role return 200', async () => {
    const p = await employeeByNo(ctx.hr, 'P-1008');
    const reads = [
      ['/api/dashboard', ['hr', 'physician', 'auditor', 'admin']],
      ['/api/plan', ['hr', 'physician', 'auditor', 'admin']],
      ['/api/occasions', ['hr', 'physician', 'auditor', 'admin']],
      [`/api/employees/${p.id}`, ['hr', 'physician', 'auditor', 'admin']],
      [`/api/employees/${p.id}/record`, ['hr', 'auditor', 'admin']],
      ['/api/audit', ['auditor', 'admin']],
      ['/api/retention', ['auditor', 'admin']],
      ['/api/users', ['admin']],
    ];
    for (const [url, roles] of reads) {
      for (const role of roles) expect((await ctx[role].get(url)).status(), `${role} ${url}`).toBe(200);
    }
  });

  test('error shape for 400 and 404', async () => {
    const r404 = await ctx.hr.get(`/api/employees/${ZERO}`);
    expect(r404.status()).toBe(404);
    expect(await r404.json()).toMatchObject({ error: expect.any(String), message: expect.any(String) });
    const r400 = await ctx.hr.post('/api/employees', { data: { personnel_no: '' } });
    expect(r400.status()).toBe(400);
    expect(await r400.json()).toMatchObject({ error: expect.any(String), message: expect.any(String) });
  });

  test('no response has a key that looks like findings or a diagnosis', async () => {
    const BAD = /befund|finding|diagnos|anamnes|symptom|medical|medizin|krankheit|illness|disease|icd/i;
    const bad = [];
    const walk = (v, where) => {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (BAD.test(k)) bad.push(`${where}.${k}`);
          walk(x, `${where}.${k}`);
        }
      }
    };
    const admin = ctx.admin;
    const get = async (url, params) => {
      const body = await json(await admin.get(url, params ? { params } : undefined), 200);
      walk(body, url);
      return body;
    };
    for (const url of ['/api/me', '/api/dashboard', '/api/occasions', '/api/employees', '/api/plan', '/api/audit', '/api/audit/verify', '/api/retention', '/api/users']) {
      await get(url);
    }
    await get('/api/audit', { limit: 5000 });
    const list = await get('/api/employees');
    for (const e of list.items) {
      await get(`/api/employees/${e.id}`);
      await get(`/api/employees/${e.id}/record`, { format: 'json' });
    }
    expect(bad).toEqual([]);
  });
});
