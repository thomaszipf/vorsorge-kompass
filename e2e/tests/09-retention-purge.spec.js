// Journey 9: admin purge dry run lists the 16-year-old exit; legal hold keeps the held employee.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, employeeByNo } = require('./helpers');

test('Journey 9: purge dry run and purge with legal hold', async ({ page }, testInfo) => {
  const admin = await apiAs('admin');
  const p1006 = await employeeByNo(admin, 'P-1006');
  const p1007 = await employeeByNo(admin, 'P-1007');

  await loginUI(page, 'admin');
  await page.getByTestId('nav-admin').click();
  await expect(page.getByTestId('admin-retention-table')).toBeVisible();
  await expect(page.getByTestId(`admin-retention-row-${p1006.id}`)).toHaveAttribute('data-expired', 'true');
  await expect(page.getByTestId(`admin-retention-row-${p1006.id}`)).toHaveAttribute('data-legal-hold', 'false');
  await expect(page.getByTestId(`admin-retention-row-${p1007.id}`)).toHaveAttribute('data-expired', 'true');
  await expect(page.getByTestId(`admin-retention-row-${p1007.id}`)).toHaveAttribute('data-legal-hold', 'true');
  await expect(page.getByTestId('admin-catalog-row-noise-85')).toBeVisible();

  await page.getByTestId('admin-purge-dry-run').click();
  const res = page.getByTestId('admin-purge-result');
  await expect(res).toHaveAttribute('data-dry-run', 'true');
  await expect(res).toHaveAttribute('data-purged-count', '1');
  await expect(page.getByTestId('admin-purge-purged').locator(`li[data-id="${p1006.id}"]`)).toHaveText('Otto Normal');
  await expect(page.getByTestId('admin-purge-kept').locator(`li[data-id="${p1007.id}"]`)).toHaveCount(1);
  await shot(page, testInfo, '09-purge-dry-run');

  // dry run deleted nothing
  await employeeByNo(admin, 'P-1006');

  // real purge through the confirmation dialog
  await page.getByTestId('admin-purge-run').click();
  await expect(page.getByTestId('purge-confirm')).toBeVisible();
  await expect(page.getByTestId('purge-confirm')).toContainText('Otto Normal');
  await page.getByTestId('purge-confirm-submit').click();
  await expect(page.getByTestId('purge-confirm')).toHaveCount(0);
  await expect(res).toHaveAttribute('data-dry-run', 'false');
  await expect(res).toHaveAttribute('data-purged-count', '1');
  await expect(page.getByTestId(`admin-retention-row-${p1006.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`admin-retention-row-${p1007.id}`)).toBeVisible();
  await shot(page, testInfo, '09-purge-done');

  const list = await json(await admin.get('/api/employees', { params: { q: 'P-1006' } }), 200);
  expect(list.items).toHaveLength(0);
  expect((await admin.get(`/api/employees/${p1006.id}`)).status()).toBe(404);
  await employeeByNo(admin, 'P-1007');

  const audit = await json(await admin.get('/api/audit', { params: { entity_id: p1006.id } }), 200);
  const purgeRow = audit.items.find((a) => a.action === 'retention.purge');
  expect(purgeRow).toBeTruthy();
  expect(purgeRow.payload).toMatchObject({ personnel_no: 'P-1006' });
  expect(purgeRow.payload.checks).toBe(1);

  // a second dry run finds nothing more to purge, the held employee stays kept
  const again = await json(await admin.post('/api/retention/purge', { data: { dry_run: true } }), 200);
  expect(again.purged).toEqual([]);
  expect(again.kept_under_hold).toEqual([p1007.id]);
  await admin.dispose();
});
