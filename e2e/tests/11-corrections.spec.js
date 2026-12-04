// Journey 11 (version 0.5): corrections and voids with reason, append-only and audited.
const { test, expect } = require('@playwright/test');
const { TODAY, loginUI, apiAs, json, shot, createEmployee, de } = require('./helpers');

const checkData = (over = {}) => ({
  occasion_code: 'noise-85', performed_on: '2026-11-20', physician_name: 'Dr. Anna Arbeitsmed', certificate_issued: true, ...over,
});

test('11a: physician voids a check entered for the wrong person; the block returns', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const doc = await apiAs('doc');
  const emp = await createEmployee(hr, {
    tag: 'J11A', first: 'Vera', last: 'Verwechselt', entry_date: '2026-11-15',
    exposures: [{ occasion_code: 'noise-85', start_date: '2026-11-15' }],
  });
  const chk = await json(await doc.post(`/api/employees/${emp.id}/checks`, { data: checkData() }), 201);
  // A second check on the same day is refused (409).
  expect((await doc.post(`/api/employees/${emp.id}/checks`, { data: checkData() })).status()).toBe(409);

  await loginUI(page, 'doc');
  await page.goto(`/#/employees/${emp.id}`);
  await expect(page.getByTestId('employee-blocked-banner')).toHaveCount(0);
  await page.getByTestId(`checks-void-${chk.id}`).click();
  await expect(page.getByTestId('check-void-form')).toBeVisible();
  await page.getByTestId('check-void-form-submit').click();
  await expect(page.getByTestId('check-void-form-error')).toBeVisible();
  await page.getByTestId('check-void-form-reason').fill('Bescheinigung gehört zu einer anderen Person');
  await page.getByTestId('check-void-form-submit').click();
  await expect(page.getByTestId('check-void-form')).toHaveCount(0);

  await expect(page.getByTestId(`checks-state-${chk.id}`)).toHaveText('storniert');
  await expect(page.getByTestId(`checks-row-${chk.id}`)).toHaveAttribute('data-voided', 'true');
  await expect(page.getByTestId(`checks-void-reason-${chk.id}`)).toContainText('anderen Person');
  await expect(page.getByTestId(`checks-void-${chk.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`checks-correct-${chk.id}`)).toHaveCount(0);
  await expect(page.getByTestId('employee-blocked-banner')).toBeVisible();
  await expect(page.getByTestId('obligations-row-noise-85')).toHaveAttribute('data-blocking', 'true');
  // physician may not correct exposures or master data
  await expect(page.locator('[data-testid^="exposures-correct-"]')).toHaveCount(0);
  await expect(page.getByTestId('employee-correct')).toHaveCount(0);
  await shot(page, testInfo, '11a-check-voided');
  await hr.dispose();
  await doc.dispose();
});

test('11b: HR corrects master data, an exposure start, an offer response and voids an offer', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const audit = await apiAs('audit');
  const emp = await createEmployee(hr, {
    tag: 'J11B', first: 'Karl', last: 'Tippfehlr', entry_date: '2023-01-01',
    exposures: [
      { occasion_code: 'noise-85', start_date: '2023-01-01' },
      { occasion_code: 'display-work', start_date: '2023-01-01' },
    ],
  });
  const off = await json(await hr.post(`/api/employees/${emp.id}/offers`, { data: { occasion_code: 'display-work', offered_on: '2026-11-20' } }), 201);
  const declined = await json(await hr.post(`/api/offers/${off.id}/response`, { data: { response: 'declined', responded_on: '2026-11-21' } }), 201);
  // Future offer dates are refused.
  expect((await hr.post(`/api/employees/${emp.id}/offers`, { data: { occasion_code: 'display-work', offered_on: '2099-01-01' } })).status()).toBe(400);

  await loginUI(page, 'hr');
  await page.goto(`/#/employees/${emp.id}`);

  // master data
  await page.getByTestId('employee-correct').click();
  await expect(page.getByTestId('employee-correct-form')).toBeVisible();
  await page.getByTestId('employee-correct-form-last-name').fill('Tippfehler');
  await page.getByTestId('employee-correct-form-reason').fill('Schreibfehler bei der Anlage');
  await page.getByTestId('employee-correct-form-submit').click();
  await expect(page.getByTestId('employee-correct-form')).toHaveCount(0);
  await expect(page.getByTestId('employee-name')).toHaveText('Tippfehler, Karl');

  // exposure start date
  const x = emp.exposures.find((e) => e.occasion_code === 'noise-85');
  await page.getByTestId(`exposures-correct-${x.id}`).click();
  await expect(page.getByTestId('exposure-correct-form')).toBeVisible();
  await page.getByTestId('exposure-correct-form-start-date').fill('2023-02-01');
  await page.getByTestId('exposure-correct-form-correction-reason').fill('Beginn laut Gefährdungsbeurteilung');
  await page.getByTestId('exposure-correct-form-submit').click();
  await expect(page.getByTestId('exposure-correct-form')).toHaveCount(0);
  await expect(page.getByTestId(`exposures-state-${x.id}`)).toHaveText('ersetzt');
  await expect(page.getByTestId(`exposures-correct-${x.id}`)).toHaveCount(0);
  await expect(page.getByTestId('obligations-due-noise-85')).toHaveText(de('2023-02-01'));

  // offer response
  await page.getByTestId(`offers-correct-${declined.id}`).click();
  await expect(page.getByTestId('offer-correct-form')).toBeVisible();
  await page.getByTestId('offer-correct-form-response').selectOption('accepted');
  await page.getByTestId('offer-correct-form-correction-reason').fill('Zusage falsch übertragen');
  await page.getByTestId('offer-correct-form-submit').click();
  await expect(page.getByTestId('offer-correct-form')).toHaveCount(0);
  await expect(page.locator('[data-testid="offers-row-display-work"][data-latest="true"]')).toHaveAttribute('data-response', 'accepted');

  // void the answer: the offer is open again; then void the offer itself
  const latest = page.locator('[data-testid="offers-row-display-work"][data-latest="true"] [data-testid^="offers-void-"]');
  await latest.click();
  await page.getByTestId('offer-void-form-reason').fill('Keine Antwort erhalten');
  await page.getByTestId('offer-void-form-submit').click();
  await expect(page.getByTestId('offer-void-form')).toHaveCount(0);
  await expect(page.getByTestId('offers-respond-display-work')).toBeVisible();
  await page.getByTestId(`offers-void-${off.id}`).click();
  await page.getByTestId('offer-void-form-reason').fill('Angebot an falsche Person');
  await page.getByTestId('offer-void-form-submit').click();
  await expect(page.getByTestId('offer-void-form')).toHaveCount(0);
  await expect(page.locator('[data-testid="offers-row-display-work"][data-voided="false"]')).toHaveCount(0);
  await expect(page.getByTestId(`offers-state-${off.id}`)).toHaveText('storniert');
  await shot(page, testInfo, '11b-corrections');

  // audit: names never in the payload; the chain and the data still verify
  const rows = (await json(await audit.get('/api/audit', { params: { entity_id: emp.id } }), 200)).items;
  const corr = rows.find((r) => r.action === 'employee.correct');
  expect(corr.payload.changed_fields).toEqual(['last_name']);
  expect(JSON.stringify(corr.payload)).not.toContain('Tippfehl');
  const v = await json(await audit.get('/api/audit/verify'), 200);
  expect(v.ok).toBe(true);
  await hr.dispose();
  await audit.dispose();
});

test('11c: HR undoes an exit, then exits and re-hires the same person', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const emp = await createEmployee(hr, {
    tag: 'J11C', first: 'Rita', last: 'Rückkehr', entry_date: '2015-01-01',
    exposures: [{ occasion_code: 'noise-85', start_date: '2015-01-01' }],
  });
  const x = emp.exposures[0];
  await json(await hr.patch(`/api/employees/${emp.id}`, { data: { exit_date: '2026-11-30' } }), 200);

  await loginUI(page, 'hr');
  await page.goto(`/#/employees/${emp.id}`);
  await expect(page.getByTestId('exposures-row-noise-85')).toHaveAttribute('data-ended', 'true');

  // undo the exit: a reason is required
  await page.getByTestId('employee-edit').click();
  await page.getByTestId('exit-form-exit-date').fill('');
  await page.getByTestId('exit-form-submit').click();
  await expect(page.getByTestId('exit-form-error')).toBeVisible();
  await page.getByTestId('exit-form-reason').fill('Austritt bei falscher Person erfasst');
  await page.getByTestId('exit-form-submit').click();
  await expect(page.getByTestId('exit-form')).toHaveCount(0);
  await expect(page.getByTestId('employee-exit-date')).toHaveText('–');
  await expect(page.getByTestId('exposures-row-noise-85')).toHaveAttribute('data-ended', 'false');
  await expect(page.getByTestId('employee-rehire')).toHaveCount(0);

  // a real exit, then a re-hire with a new activity
  await json(await hr.patch(`/api/employees/${emp.id}`, { data: { exit_date: '2020-06-30', reason: 'Austritt laut Personalakte' } }), 200);
  await page.reload();
  await page.getByTestId('employee-rehire').click();
  await expect(page.getByTestId('rehire-form')).toBeVisible();
  await page.getByTestId('rehire-form-rehire-date').fill(TODAY);
  await page.getByTestId('rehire-form-occasion').selectOption('noise-85');
  await page.getByTestId('rehire-form-submit').click();
  await expect(page.getByTestId('rehire-form')).toHaveCount(0);
  await expect(page.getByTestId('employee-exit-date')).toHaveText('–');
  await expect(page.getByTestId('employee-entry-date')).toHaveText(de(TODAY));
  await expect(page.locator('[data-testid="exposures-row-noise-85"][data-ended="false"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="exposures-row-noise-85"][data-ended="true"]')).toHaveCount(1);
  // a new episode: the first Vorsorge is due again before the start
  await expect(page.getByTestId('employee-blocked-banner')).toBeVisible();
  await shot(page, testInfo, '11c-rehire');

  const d = await json(await hr.get(`/api/employees/${emp.id}`), 200);
  expect(d.exposures.find((e) => e.id === x.id)).toMatchObject({ end_date: '2020-06-30', ended_by_exit: false });
  await hr.dispose();
});

test('11d: an auditor sees no correction or void buttons', async ({ page }) => {
  const hr = await apiAs('hr');
  const doc = await apiAs('doc');
  const emp = await createEmployee(hr, {
    tag: 'J11D', entry_date: '2026-11-15', exposures: [{ occasion_code: 'noise-85', start_date: '2026-11-15' }],
  });
  await json(await doc.post(`/api/employees/${emp.id}/checks`, { data: checkData() }), 201);
  await loginUI(page, 'audit');
  await page.goto(`/#/employees/${emp.id}`);
  await expect(page.getByTestId('employee-checks-table')).toBeVisible();
  for (const sel of ['employee-correct', 'employee-rehire']) await expect(page.getByTestId(sel)).toHaveCount(0);
  for (const prefix of ['checks-void-', 'checks-correct-', 'exposures-correct-', 'exposures-void-', 'exposures-reopen-', 'offers-void-', 'offers-correct-']) {
    await expect(page.locator(`[data-testid^="${prefix}"]`)).toHaveCount(0);
  }
  await hr.dispose();
  await doc.dispose();
});
