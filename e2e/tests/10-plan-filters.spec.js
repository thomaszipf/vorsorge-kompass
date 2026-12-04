// Journey 10: plan page filters by status and kind.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, employeeByNo } = require('./helpers');

test('Journey 10: plan filters by status and kind', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const plan = (await json(await hr.get('/api/plan'), 200)).items;
  const p1001 = await employeeByNo(hr, 'P-1001');
  const p1004 = await employeeByNo(hr, 'P-1004');
  const p1009 = await employeeByNo(hr, 'P-1009');
  const total = plan.length;
  const n = (f) => plan.filter(f).length;

  await loginUI(page, 'hr');
  await page.getByTestId('nav-plan').click();
  const rows = page.locator('[data-testid^="plan-row-"]');
  await expect(page.getByTestId('plan-count')).toHaveText(`${total} von ${total} Terminen`);
  await expect(rows).toHaveCount(total);
  // sorted by due date, overdue first
  const dues = plan.map((o) => o.due_on);
  expect([...dues].sort()).toEqual(dues);

  // status overdue
  await page.getByTestId('plan-filter-status').selectOption('overdue');
  const overdue = n((o) => o.status === 'overdue');
  expect(overdue).toBeGreaterThan(0);
  await expect(page.getByTestId('plan-count')).toHaveText(`${overdue} von ${total} Terminen`);
  await expect(rows).toHaveCount(overdue);
  await expect(page.locator('[data-testid^="plan-row-"]:not([data-status="overdue"])')).toHaveCount(0);
  await expect(page.getByTestId(`plan-row-${p1001.id}-noise-85`)).toBeVisible();
  await expect(page.getByTestId(`plan-row-${p1004.id}-display-work`)).toBeVisible();

  // + kind offer
  await page.getByTestId('plan-filter-kind').selectOption('offer');
  const overdueOffer = n((o) => o.status === 'overdue' && o.kind === 'offer');
  await expect(page.getByTestId('plan-count')).toHaveText(`${overdueOffer} von ${total} Terminen`);
  await expect(page.locator('[data-testid^="plan-row-"]:not([data-kind="offer"])')).toHaveCount(0);
  await expect(page.getByTestId(`plan-row-${p1004.id}-display-work`)).toBeVisible();
  await expect(page.getByTestId(`plan-row-${p1001.id}-noise-85`)).toHaveCount(0);
  await shot(page, testInfo, '10-plan-overdue-offer');

  // kind mandatory only
  await page.getByTestId('plan-filter-status').selectOption('');
  await page.getByTestId('plan-filter-kind').selectOption('mandatory');
  const mand = n((o) => o.kind === 'mandatory');
  await expect(page.getByTestId('plan-count')).toHaveText(`${mand} von ${total} Terminen`);
  await expect(page.locator('[data-testid^="plan-row-"]:not([data-kind="mandatory"])')).toHaveCount(0);

  // blocked
  await page.getByTestId('plan-filter-kind').selectOption('');
  await page.getByTestId('plan-filter-status').selectOption('blocked');
  const blocked = n((o) => o.blocking);
  expect(blocked).toBeGreaterThan(0);
  await expect(page.getByTestId('plan-count')).toHaveText(`${blocked} von ${total} Terminen`);
  await expect(page.locator('[data-testid^="plan-row-"]:not([data-blocking="true"])')).toHaveCount(0);
  await expect(page.getByTestId(`plan-row-${p1001.id}-noise-85`)).toBeVisible();

  // due soon
  await page.getByTestId('plan-filter-status').selectOption('due_soon');
  await expect(page.getByTestId('plan-count')).toHaveText(`${n((o) => o.status === 'due_soon')} von ${total} Terminen`);
  await expect(page.getByTestId(`plan-row-${p1009.id}-respiratory-protection-group-2-3`)).toBeVisible();
  await expect(page.locator('[data-testid^="plan-row-"]:not([data-status="due_soon"])')).toHaveCount(0);

  // date range is sent to the server
  await page.getByTestId('plan-filter-status').selectOption('');
  const ranged = (await json(await hr.get('/api/plan', { params: { from: '2026-12-02', to: '2027-01-31' } }), 200)).items;
  await page.getByTestId('plan-from').fill('2026-12-02');
  await page.getByTestId('plan-from').dispatchEvent('change');
  await page.getByTestId('plan-to').fill('2027-01-31');
  await page.getByTestId('plan-to').dispatchEvent('change');
  await expect(page.getByTestId('plan-count')).toHaveText(`${ranged.length} von ${ranged.length} Terminen`);
  await expect(page.locator('[data-testid^="plan-row-"][data-status="overdue"]')).toHaveCount(0);
  await shot(page, testInfo, '10-plan-range');
  await hr.dispose();
});
