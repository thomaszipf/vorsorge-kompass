// Journey 6: HR sets exit date -> post-exposure offer appears for the carcinogen exposure.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, createEmployee, addMonths, de, TODAY } = require('./helpers');

const CODE = 'carcinogen-listed-substance';

test('Journey 6: exit starts the post-exposure phase of a carcinogen exposure', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const doc = await apiAs('doc');
  const start = '2026-09-01';
  const checkOn = '2026-08-25';
  const emp = await createEmployee(hr, {
    tag: 'J6', first: 'Carl', last: 'Chromat', entry_date: start,
    exposures: [{ occasion_code: CODE, start_date: start, note: 'Galvanik, Chrom-VI' }],
  });
  await json(await doc.post(`/api/employees/${emp.id}/checks`, {
    data: { occasion_code: CODE, performed_on: checkOn, physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true },
  }), 201);

  const before = (await json(await hr.get(`/api/employees/${emp.id}`), 200)).obligations[0];
  expect(before).toMatchObject({ occasion_code: CODE, due_on: addMonths(start, 12), blocking: false, post_exposure: false });

  await loginUI(page, 'hr');
  await page.goto(`/#/employees/${emp.id}`);
  await expect(page.getByTestId('obligations-due-' + CODE)).toHaveText(de(addMonths(start, 12))); // AMR 2.1 Nr. 3: from the activity start
  await expect(page.getByTestId('employee-exit-date')).toHaveText('–');

  await page.getByTestId('employee-edit').click();
  await expect(page.getByTestId('exit-form')).toBeVisible();
  await page.getByTestId('exit-form-exit-date').fill(TODAY);
  await page.getByTestId('exit-form-submit').click();
  await expect(page.getByTestId('exit-form')).toHaveCount(0);
  await expect(page.getByTestId('employee-exit-date')).toHaveText(de(TODAY));

  // post-exposure: earlier of exit + 36 months and last check + 36 months (spec section 3)
  const expected = [addMonths(TODAY, 36), addMonths(checkOn, 36)].sort()[0];
  const row = page.getByTestId('obligations-row-' + CODE);
  await expect(page.getByTestId('obligations-due-' + CODE)).toHaveText(de(expected));
  await expect(row).toHaveAttribute('data-blocking', 'false');
  await expect(row).not.toHaveAttribute('data-status', 'ended');
  // the row is marked as post-exposure and offers its own shortcut
  await expect(page.getByTestId('obligations-post-exposure-' + CODE)).toHaveText('nachgehend');
  await expect(page.getByTestId('obligations-offer-' + CODE)).toBeVisible();
  await shot(page, testInfo, '06-exit-post-exposure');

  const after = (await json(await hr.get(`/api/employees/${emp.id}`), 200)).obligations[0];
  expect(after).toMatchObject({ occasion_code: CODE, post_exposure: true, due_on: expected, blocking: false, exposure_end: TODAY });

  // HR sends the post-exposure offer
  await page.getByTestId('obligations-offer-' + CODE).click();
  await expect(page.getByTestId('offer-form-occasion')).toHaveValue(CODE);
  await page.getByTestId('offer-form-offered-on').fill(TODAY);
  await page.getByTestId('offer-form-submit').click();
  await expect(page.getByTestId('offer-form')).toHaveCount(0);
  await expect(page.getByTestId('offers-row-' + CODE)).toHaveAttribute('data-response', 'pending');
  await expect(page.getByTestId('offers-respond-' + CODE)).toBeVisible();
  await shot(page, testInfo, '06-post-exposure-offer-sent');

  // the 40-year retention of the carcinogen applies from the exit
  const admin = await apiAs('admin');
  const ret = (await json(await admin.get('/api/retention'), 200)).items.find((x) => x.employee_id === emp.id);
  expect(ret).toMatchObject({ expired: false, retention_until: addMonths(TODAY, 40 * 12) });
  await admin.dispose();
  await hr.dispose();
  await doc.dispose();
});
