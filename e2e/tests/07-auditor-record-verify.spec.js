// Journey 7: auditor prints the Vorsorgekartei and verifies the chain -> ok.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, employeeByNo } = require('./helpers');

test('Journey 7: auditor prints the Vorsorgekartei and verifies the hash chain', async ({ page, context }, testInfo) => {
  const audit = await apiAs('audit');
  const p = await employeeByNo(audit, 'P-1005');

  await loginUI(page, 'audit');
  await page.goto(`/#/employees/${p.id}`);
  await expect(page.getByTestId('employee-personnel-no')).toHaveText('P-1005');
  const link = page.getByTestId('employee-print-record');
  await expect(link).toHaveAttribute('href', `/api/employees/${p.id}/record?format=html`);
  const [popup] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await popup.waitForLoadState();
  await expect(popup).toHaveTitle(/Vorsorgekartei .*\(P-1005\)/);
  await expect(popup.locator('h1')).toHaveText('Vorsorgekartei');
  await expect(popup.locator('body')).toContainText('Durchgeführte Vorsorge');
  await expect(popup.locator('body')).toContainText('02.11.2064'); // retention 40 years after exit
  await shot(popup, testInfo, '07-vorsorgekartei');
  await popup.close();

  const rec = await json(await audit.get(`/api/employees/${p.id}/record`, { params: { format: 'json' } }), 200);
  expect(rec.employee.personnel_no).toBe('P-1005');
  expect(rec.checks).toHaveLength(4);
  expect(rec.retention_until).toBe('2064-11-02');
  expect(Array.isArray(rec.audit)).toBe(true);
  expect(rec.audit.length).toBeGreaterThan(0);

  await page.getByTestId('nav-audit').click();
  await expect(page.getByTestId('audit-table')).toBeVisible();
  await expect(page.locator('[data-testid^="audit-row-"]').first()).toBeVisible();
  await page.getByTestId('audit-limit').selectOption('50');
  await expect(page.locator('[data-testid^="audit-row-"]')).toHaveCount(50);
  await page.getByTestId('audit-verify').click();
  const result = page.getByTestId('audit-verify-result');
  await expect(result).toHaveAttribute('data-ok', 'true');
  await expect(result).toContainText('Kette intakt.');
  await expect(result).toHaveAttribute('data-first-bad-seq', '');
  await shot(page, testInfo, '07-audit-verify-ok');

  const v = await json(await audit.get('/api/audit/verify'), 200);
  expect(v).toMatchObject({ ok: true, first_bad_seq: null, data_ok: true });
  expect(v.rows).toBeGreaterThan(10);

  // filter by entity: rows of the employee only
  await page.getByTestId('audit-filter-entity').fill(p.id);
  await page.getByTestId('audit-filter-apply').click();
  const rows = page.locator('[data-testid^="audit-row-"]');
  await expect(rows.first()).toBeVisible();
  const api = await json(await audit.get('/api/audit', { params: { entity_id: p.id } }), 200);
  await expect(rows).toHaveCount(api.items.length);
  await audit.dispose();
});
