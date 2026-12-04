// Journey 5: physician corrects a check with reason -> old check shown as superseded.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, createEmployee, addMonths, de } = require('./helpers');

test('Journey 5: correction supersedes the old check', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const doc = await apiAs('doc');
  const emp = await createEmployee(hr, {
    tag: 'J5', first: 'Konrad', last: 'Korrektur', entry_date: '2026-11-15',
    exposures: [{ occasion_code: 'noise-85', start_date: '2026-11-15' }],
  });
  const wrong = await json(await doc.post(`/api/employees/${emp.id}/checks`, {
    data: { occasion_code: 'noise-85', performed_on: '2026-11-20', physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true },
  }), 201);

  await loginUI(page, 'doc');
  await page.goto(`/#/employees/${emp.id}`);
  await expect(page.getByTestId(`checks-row-${wrong.id}`)).toHaveAttribute('data-superseded', 'false');
  await expect(page.getByTestId('obligations-due-noise-85')).toHaveText(de(addMonths('2026-11-15', 12))); // AMR 2.1 Nr. 3: from the activity start

  await page.getByTestId(`checks-correct-${wrong.id}`).click();
  await expect(page.getByTestId('correct-form')).toBeVisible();
  await expect(page.getByTestId('correct-form-occasion')).toBeDisabled();
  await expect(page.getByTestId('correct-form-performed-on')).toHaveValue('2026-11-20');
  // reason is required
  await page.getByTestId('correct-form-performed-on').fill('2026-11-13');
  await page.getByTestId('correct-form-submit').click();
  await expect(page.getByTestId('correct-form-error')).toBeVisible();
  await page.getByTestId('correct-form-correction-reason').fill('Datum falsch übertragen, laut Bescheinigung 13.11.');
  await page.getByTestId('correct-form-submit').click();
  await expect(page.getByTestId('correct-form')).toHaveCount(0);

  const old = page.getByTestId(`checks-row-${wrong.id}`);
  await expect(old).toHaveAttribute('data-superseded', 'true');
  await expect(old).toHaveClass(/row-superseded/);
  await expect(page.getByTestId(`checks-state-${wrong.id}`)).toHaveText('ersetzt');
  await expect(page.getByTestId(`checks-superseded-reason-${wrong.id}`)).toContainText('Datum falsch übertragen');
  await expect(page.getByTestId(`checks-correct-${wrong.id}`)).toHaveCount(0);
  const fresh = page.locator('[data-testid^="checks-row-"][data-occasion="noise-85"][data-superseded="false"]');
  await expect(fresh).toHaveCount(1);
  await expect(fresh).toHaveAttribute('data-performed-on', '2026-11-13');
  await expect(page.getByTestId('obligations-due-noise-85')).toHaveText(de(addMonths('2026-11-15', 12)));
  await shot(page, testInfo, '05-check-correction');

  const d = await json(await hr.get(`/api/employees/${emp.id}`), 200);
  expect(d.checks).toHaveLength(2);
  const corr = d.checks.find((c) => c.id !== wrong.id);
  expect(corr).toMatchObject({ supersedes_id: wrong.id, performed_on: '2026-11-13' });
  expect(corr.correction_reason).toContain('Datum falsch');
  // the old row is unchanged (append-only)
  expect(d.checks.find((c) => c.id === wrong.id)).toMatchObject({ performed_on: '2026-11-20', supersedes_id: null });
  await hr.dispose();
  await doc.dispose();
});
