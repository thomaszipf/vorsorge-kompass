// Journey 3: physician records the check -> block ends; next due = performed + 12 months.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, employeeByNo, addMonths, de, TODAY } = require('./helpers');

test('Journey 3: physician records the check for blocked new starter P-1003', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const p = await employeeByNo(hr, 'P-1003');
  expect(p.blocked).toBe(true);

  await loginUI(page, 'doc');
  await expect(page.getByTestId(`dashboard-blocked-row-${p.id}`)).toBeVisible();
  await page.goto(`/#/employees/${p.id}`);
  await expect(page.getByTestId('employee-blocked-banner')).toBeVisible();
  await expect(page.getByTestId('obligations-row-noise-85')).toHaveAttribute('data-blocking', 'true');

  await page.getByTestId('obligations-check-noise-85').click();
  await expect(page.getByTestId('check-form')).toBeVisible();
  await expect(page.getByTestId('check-form-occasion')).toHaveValue('noise-85');
  await expect(page.getByTestId('check-form-physician-name')).toHaveValue('Dr. Anna Arbeitsmed');
  await expect(page.getByTestId('check-form-certificate-issued')).toBeChecked();
  await page.getByTestId('check-form-performed-on').fill(TODAY);
  await page.getByTestId('check-form-next-due-on').fill('');
  await page.getByTestId('check-form-submit').click();
  await expect(page.getByTestId('check-form')).toHaveCount(0);

  // AMR 2.1 Nr. 3 (version 0.5): the first follow-up counts from the activity start (seed: 2026-11-29).
  const expected = addMonths('2026-11-29', 12);
  await expect(page.getByTestId('employee-blocked-banner')).toHaveCount(0);
  const row = page.getByTestId('obligations-row-noise-85');
  await expect(row).toHaveAttribute('data-blocking', 'false');
  await expect(row).toHaveAttribute('data-status', 'ok');
  await expect(page.getByTestId('obligations-due-noise-85')).toHaveText(de(expected));
  await expect(page.getByTestId('employee-next-due')).toHaveText(de(expected));
  const newCheck = page.locator(`[data-testid^="checks-row-"][data-occasion="noise-85"][data-performed-on="${TODAY}"]`);
  await expect(newCheck).toHaveCount(1);
  await expect(newCheck).toHaveAttribute('data-superseded', 'false');
  await shot(page, testInfo, '03-check-ends-block');

  await page.getByTestId('nav-dashboard').click();
  await expect(page.getByTestId('dashboard-tiles')).toBeVisible();
  await expect(page.getByTestId(`dashboard-blocked-row-${p.id}`)).toHaveCount(0);

  const detail = await json(await hr.get(`/api/employees/${p.id}`), 200);
  expect(detail.obligations.find((o) => o.occasion_code === 'noise-85'))
    .toMatchObject({ blocking: false, status: 'ok', due_on: expected, last_check_on: TODAY });
  await hr.dispose();
});

test('Journey 3b: a check date in the future is refused (400)', async ({ page }) => {
  const hr = await apiAs('hr');
  const p = await employeeByNo(hr, 'P-1003');
  await hr.dispose();
  await loginUI(page, 'doc');
  await page.goto(`/#/employees/${p.id}`);
  await page.getByTestId('employee-record-check').click();
  await page.getByTestId('check-form-occasion').selectOption('noise-85');
  await page.getByTestId('check-form-performed-on').fill(addMonths(TODAY, 1));
  await page.getByTestId('check-form-submit').click();
  await expect(page.getByTestId('check-form-error')).toBeVisible();
  await expect(page.getByTestId('check-form')).toBeVisible();
  await page.getByTestId('check-form-cancel').click();
  await expect(page.getByTestId('check-form')).toHaveCount(0);
});
