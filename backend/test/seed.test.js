// Demo seed against the real catalog (catalog/occasions.json + catalog/demo-seed.json),
// APP_NOW = 2026-12-02. Expected numbers: catalog/README.md, "Demo seed: scenarios".
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, seedDemo, upsertCatalog } from '../src/catalog.js';
import { api, loginAll, setup } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CATALOG = path.resolve(here, '../../catalog/occasions.json');
const SEED = path.resolve(here, '../../catalog/demo-seed.json');
const available = fs.existsSync(CATALOG) && fs.existsSync(SEED);

describe('demo seed with the real catalog', { skip: !available && 'catalog files missing' }, () => {
  let ctx; let c; let byNo;
  before(async () => {
    ctx = await setup('seed', { catalog: false });
    await upsertCatalog(ctx.pool, await readJson(CATALOG));
    const n = await seedDemo(ctx.pool, await readJson(SEED), '2026-12-02');
    assert.equal(n, 12);
    c = await loginAll(ctx.app);
    const list = await api(ctx.app, c.hr)('GET', '/api/employees');
    byNo = Object.fromEntries(list.body.items.map((e) => [e.personnel_no, e]));
  });
  after(() => ctx.close());

  test('seed runs only once', async () => {
    assert.equal(await seedDemo(ctx.pool, await readJson(SEED), '2026-12-02'), 0);
  });

  test('catalog: 31 occasions', async () => {
    const res = await api(ctx.app, c.hr)('GET', '/api/occasions');
    assert.equal(res.body.items.length, 31);
  });

  test('dashboard counts: overdue 4, blocked 3, due soon 2, offered 1, offers pending 1', async () => {
    const res = await api(ctx.app, c.hr)('GET', '/api/dashboard');
    assert.equal(res.status, 200);
    const { counts } = res.body;
    assert.deepEqual(res.body.overdue.map((o) => o.personnel_no).sort(), ['P-1001', 'P-1002', 'P-1003', 'P-1004']);
    assert.deepEqual(res.body.blocked.map((b) => b.employee.personnel_no).sort(), ['P-1001', 'P-1002', 'P-1003']);
    assert.deepEqual(res.body.due_soon.map((o) => `${o.personnel_no} ${o.occasion_code}`).sort(),
      ['P-1009 respiratory-protection-group-2-3', 'P-1012 tropics-stay']);
    // P-1009 display work has a pending offer: status offered, not due soon (version 0.5).
    assert.deepEqual(res.body.offered.map((o) => `${o.personnel_no} ${o.occasion_code}`), ['P-1009 display-work']);
    assert.equal(counts.overdue, 4);
    assert.equal(counts.blocked, 3);
    assert.equal(counts.due_soon, 2);
    assert.equal(counts.offers_pending, 1);
  });

  const obligations = async (no) => (await api(ctx.app, c.hr)('GET', `/api/employees/${byNo[no].id}`)).body.obligations;

  test('scenario due dates of catalog/README.md', async () => {
    const one = async (no, code) => (await obligations(no)).find((o) => o.occasion_code === code);
    assert.equal((await one('P-1001', 'noise-85')).due_on, '2025-06-06');
    assert.equal((await one('P-1002', 'respiratory-protection-group-2-3')).due_on, '2026-11-02');
    const p3 = await one('P-1003', 'noise-85');
    assert.equal(p3.due_on, '2026-11-29');
    assert.equal(p3.blocking, true);
    const p4 = await one('P-1004', 'display-work');
    assert.equal(p4.offer_state.response, 'declined');
    assert.equal(p4.status, 'overdue');
    assert.equal(p4.blocking, false);
    const p5 = await one('P-1005', 'carcinogen-listed-substance');
    assert.equal(p5.post_exposure, true);
    // Decision 2026-12-02: earlier of end + 36 (2027-11-02) and last check (-800 d) + 36.
    assert.equal(p5.due_on, '2027-09-23');
    assert.equal(p5.status, 'ok');
    assert.equal((await one('P-1008', 'display-work')).status, 'ok');
    assert.equal((await one('P-1009', 'respiratory-protection-group-2-3')).due_on, '2027-01-01');
    const p9d = await one('P-1009', 'display-work');
    assert.equal(p9d.due_on, '2026-12-12');
    assert.equal(p9d.offer_state.response, 'pending');
    assert.equal(byNo['P-1009'].next_due_on, '2026-12-12');
    assert.equal(byNo['P-1009'].blocked, false);
    const p12 = await one('P-1012', 'tropics-stay');
    assert.equal(p12.due_on, '2026-12-16');
    assert.equal(p12.blocking, false);
  });

  test('retention: expired P-1006 and P-1007 (hold); dry run purges P-1006 only', async () => {
    const ret = await api(ctx.app, c.audit)('GET', '/api/retention');
    const expired = ret.body.items.filter((r) => r.expired);
    assert.deepEqual(expired.map((r) => r.personnel_no).sort(), ['P-1006', 'P-1007']);
    assert.equal(ret.body.items.find((r) => r.personnel_no === 'P-1007').legal_hold, true);
    assert.equal(ret.body.items.find((r) => r.personnel_no === 'P-1005').retention_until, '2064-11-02');
    const dry = await api(ctx.app, c.admin)('POST', '/api/retention/purge', { dry_run: true });
    assert.deepEqual(dry.body.purged, [byNo['P-1006'].id]);
    assert.deepEqual(dry.body.kept_under_hold, [byNo['P-1007'].id]);
  });

  test('the seeded chain verifies', async () => {
    const res = await api(ctx.app, c.audit)('GET', '/api/audit/verify');
    assert.equal(res.body.ok, true);
  });
});
