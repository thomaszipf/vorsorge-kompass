// Journey 4: HR sends an offer, employee declines -> offer due again at the interval.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, createEmployee, addMonths, de, TODAY } = require('./helpers');

test('Journey 4: declined offer is due again after the interval', async ({ page }, testInfo) => {
  const hr = await apiAs('hr');
  const start = '2026-11-02';
  const emp = await createEmployee(hr, {
    tag: 'J4', first: 'Olga', last: 'Offerta', department: 'Verwaltung', entry_date: start,
    exposures: [{ occasion_code: 'display-work', start_date: start, note: 'Bildschirmarbeitsplatz' }],
  });

  await loginUI(page, 'hr');
  await page.goto(`/#/employees/${emp.id}`);
  const row = page.getByTestId('obligations-row-display-work');
  await expect(row).toHaveAttribute('data-kind', 'offer');
  await expect(row).toHaveAttribute('data-blocking', 'false');
  await expect(page.getByTestId('obligations-due-display-work')).toHaveText(de(start));
  await expect(page.getByTestId('employee-blocked-banner')).toHaveCount(0);

  // send the offer
  await page.getByTestId('obligations-offer-display-work').click();
  await expect(page.getByTestId('offer-form')).toBeVisible();
  await expect(page.getByTestId('offer-form-occasion')).toHaveValue('display-work');
  await page.getByTestId('offer-form-offered-on').fill(TODAY);
  await page.getByTestId('offer-form-submit').click();
  await expect(page.getByTestId('offer-form')).toHaveCount(0);
  await expect(page.getByTestId('offers-row-display-work')).toHaveAttribute('data-response', 'pending');
  // a pending offer answers the current due date; the date does not move
  await expect(page.getByTestId('obligations-due-display-work')).toHaveText(de(start));
  // version 0.5: the obligation is `offered` (not overdue) while the offer is pending
  await expect(row).toHaveAttribute('data-status', 'offered');
  await expect(page.getByTestId('obligations-status-display-work')).toHaveText('angeboten');

  // the employee declines
  await page.getByTestId('offers-respond-display-work').click();
  await expect(page.getByTestId('response-form')).toBeVisible();
  await page.getByTestId('response-form-response').selectOption('declined');
  await page.getByTestId('response-form-responded-on').fill(TODAY);
  await page.getByTestId('response-form-submit').click();
  await expect(page.getByTestId('response-form')).toHaveCount(0);

  await expect(page.locator('[data-testid="offers-row-display-work"][data-response="declined"]')).toHaveCount(1);
  await expect(page.getByTestId('offers-respond-display-work')).toHaveCount(0);
  // AMR 2.1 Nr. 3 (version 0.5): the first follow-up counts from the start of the activity.
  const expected = addMonths(start, 12);
  await expect(page.getByTestId('obligations-due-display-work')).toHaveText(de(expected));
  await expect(row).toHaveAttribute('data-status', 'ok');
  await expect(row).toHaveAttribute('data-blocking', 'false');
  // the duty to offer again stays: HR can still send an offer for this occasion
  await expect(page.getByTestId('obligations-offer-display-work')).toBeVisible();
  await shot(page, testInfo, '04-offer-declined');

  const d = await json(await hr.get(`/api/employees/${emp.id}`), 200);
  const ob = d.obligations.find((o) => o.occasion_code === 'display-work');
  expect(ob).toMatchObject({ due_on: expected, status: 'ok', blocking: false, kind: 'offer' });
  expect(ob.offer_state).toMatchObject({ offered_on: TODAY, response: 'declined' });
  // offers are append-only: the response is a new row, the pending row stays
  expect(d.offers.map((o) => o.response).sort()).toEqual(['declined', 'pending']);
  await hr.dispose();
});
