// Runs first: the seeded dashboard counts of catalog/README.md (APP_NOW=2026-12-02),
// before any journey changes data.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, json, shot, employeeByNo } = require('./helpers');

test.describe('Seed: dashboard counts before any journey', () => {
  test('dashboard shows the seeded counts and rows', async ({ page }, testInfo) => {
    const hr = await apiAs('hr');
    const d = await json(await hr.get('/api/dashboard'), 200);
    // Expected numbers from catalog/README.md "Demo seed".
    expect(d.counts).toMatchObject({ overdue: 4, blocked: 3, due_soon: 2, offers_pending: 1 });
    // 12 seed employees, 3 of them exited (P-1005, P-1006, P-1007).
    expect(d.counts.employees).toBe(9);

    const ids = {};
    for (const no of ['P-1001', 'P-1002', 'P-1003', 'P-1004', 'P-1009', 'P-1012']) ids[no] = (await employeeByNo(hr, no)).id;
    expect(d.overdue.map((o) => o.personnel_no).sort()).toEqual(['P-1001', 'P-1002', 'P-1003', 'P-1004']);
    expect(d.blocked.map((b) => b.employee.personnel_no).sort()).toEqual(['P-1001', 'P-1002', 'P-1003']);
    expect(d.due_soon.map((o) => `${o.personnel_no}/${o.occasion_code}`).sort())
      .toEqual(['P-1009/respiratory-protection-group-2-3', 'P-1012/tropics-stay']);
    // Version 0.5: P-1009 display work has a pending offer, so it is `offered`, not due soon.
    expect(d.offered.map((o) => `${o.personnel_no}/${o.occasion_code}`)).toEqual(['P-1009/display-work']);

    // Due dates from the README table.
    const due = (no, code) => d.overdue.concat(d.due_soon, d.offered).find((o) => o.personnel_no === no && o.occasion_code === code)?.due_on;
    expect(due('P-1001', 'noise-85')).toBe('2025-06-06');
    expect(due('P-1002', 'respiratory-protection-group-2-3')).toBe('2026-11-02');
    expect(due('P-1003', 'noise-85')).toBe('2026-11-29');
    expect(due('P-1009', 'respiratory-protection-group-2-3')).toBe('2027-01-01');
    expect(due('P-1012', 'tropics-stay')).toBe('2026-12-16');

    await loginUI(page, 'hr');
    await expect(page.getByTestId('dashboard-count-overdue')).toHaveText('4');
    await expect(page.getByTestId('dashboard-count-blocked')).toHaveText('3');
    await expect(page.getByTestId('dashboard-count-due-soon')).toHaveText('2');
    await expect(page.getByTestId(`dashboard-offered-row-${ids['P-1009']}-display-work`)).toHaveAttribute('data-status', 'offered');
    await expect(page.getByTestId('dashboard-count-offers-pending')).toHaveText('1');
    await expect(page.getByTestId('dashboard-count-employees')).toHaveText('9');
    for (const no of ['P-1001', 'P-1002', 'P-1003']) {
      await expect(page.getByTestId(`dashboard-blocked-row-${ids[no]}`)).toBeVisible();
    }
    const p1004 = page.getByTestId(`dashboard-overdue-row-${ids['P-1004']}-display-work`);
    await expect(p1004).toHaveAttribute('data-kind', 'offer');
    await expect(p1004).toHaveAttribute('data-blocking', 'false');
    await expect(page.getByTestId(`dashboard-due-soon-row-${ids['P-1012']}-tropics-stay`)).toHaveAttribute('data-blocking', 'false');
    await shot(page, testInfo, '00-seed-dashboard');
    await hr.dispose();
  });

  test('seeded retention: P-1006 and P-1007 expired, P-1007 under legal hold', async () => {
    const admin = await apiAs('admin');
    const r = await json(await admin.get('/api/retention'), 200);
    const by = Object.fromEntries(r.items.map((x) => [x.personnel_no, x]));
    expect(r.items.filter((x) => x.expired).map((x) => x.personnel_no).sort()).toEqual(['P-1006', 'P-1007']);
    expect(by['P-1006']).toMatchObject({ expired: true, legal_hold: false, retention_until: '2025-10-07' });
    expect(by['P-1007']).toMatchObject({ expired: true, legal_hold: true, retention_until: '2025-06-29' });
    expect(by['P-1005']).toMatchObject({ expired: false, retention_until: '2064-11-02' });
    await admin.dispose();
  });
});
