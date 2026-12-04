// Journey 2: HR creates a new starter with a mandatory exposure -> employee blocked on dashboard.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, uniqueNo, de, TODAY } = require('./helpers');

test('Journey 2: new starter with mandatory exposure is blocked', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const before = await json(await hr.get('/api/dashboard'), 200);
  const no = uniqueNo('J2');

  await loginUI(page, 'hr');
  await page.getByTestId('nav-employees').click();
  await page.getByTestId('employees-new').click();
  const dlg = page.getByTestId('employee-form');
  await expect(dlg).toBeVisible();
  await page.getByTestId('employee-form-personnel-no').fill(no);
  await page.getByTestId('employee-form-first-name').fill('Nina');
  await page.getByTestId('employee-form-last-name').fill('Neustart');
  await page.getByTestId('employee-form-department').fill('Produktion');
  await page.getByTestId('employee-form-entry-date').fill(TODAY);
  await page.getByTestId('employee-form-submit').click();
  await expect(dlg).toHaveCount(0);
  await expect(page).toHaveURL(/#\/employees\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('employee-personnel-no')).toHaveText(no);
  await expect(page.getByTestId('employee-entry-date')).toHaveText(de(TODAY));
  await expect(page.getByTestId('employee-blocked-banner')).toHaveCount(0);
  const id = page.url().split('/').pop();

  await page.getByTestId('employee-add-exposure').click();
  await expect(page.getByTestId('exposure-form')).toBeVisible();
  await page.getByTestId('exposure-form-occasion').selectOption('noise-85');
  await expect(page.getByTestId('exposure-form-occasion-info')).toContainText('ArbMedVV Anhang Teil 3');
  await page.getByTestId('exposure-form-start-date').fill(TODAY);
  await page.getByTestId('exposure-form-note').fill('Presse 3, Halle B');
  await page.getByTestId('exposure-form-submit').click();
  await expect(page.getByTestId('exposure-form')).toHaveCount(0);

  await expect(page.getByTestId('exposures-row-noise-85')).toHaveAttribute('data-ended', 'false');
  await expect(page.getByTestId('employee-blocked-banner')).toBeVisible();
  await expect(page.getByTestId('employee-blocked-occasions').locator('li[data-occasion="noise-85"]')).toHaveCount(1);
  const row = page.getByTestId('obligations-row-noise-85');
  await expect(row).toHaveAttribute('data-blocking', 'true');
  await expect(row).toHaveAttribute('data-kind', 'mandatory');
  await expect(page.getByTestId('obligations-due-noise-85')).toHaveText(de(TODAY));
  await shot(page, testInfo, '02-new-starter-employee');

  await page.getByTestId('nav-dashboard').click();
  await expect(page.getByTestId(`dashboard-blocked-row-${id}`)).toBeVisible();
  await expect(page.getByTestId('dashboard-count-blocked')).toHaveText(String(before.counts.blocked + 1));
  await shot(page, testInfo, '02-new-starter-blocked');

  // employee list shows the block too
  await page.getByTestId('nav-employees').click();
  await expect(page.getByTestId(`employees-row-${no}`)).toHaveAttribute('data-blocked', 'true');

  const detail = await json(await hr.get(`/api/employees/${id}`), 200);
  expect(detail.obligations).toEqual([expect.objectContaining({ occasion_code: 'noise-85', blocking: true, due_on: TODAY })]);
  await hr.dispose();
});
