// Journey 1: login per role; wrong password refused; role hides buttons.
const { test, expect } = require('@playwright/test');
const { loginUI, apiAs, shot, employeeByNo, PASSWORD } = require('./helpers');

const ROLES = [
  { user: 'hr', role: 'hr', name: 'Petra Personal', audit: false, admin: false },
  { user: 'doc', role: 'physician', name: 'Dr. Anna Arbeitsmed', audit: false, admin: false },
  { user: 'audit', role: 'auditor', name: 'Udo Prüfer', audit: true, admin: false },
  { user: 'admin', role: 'admin', name: null, audit: true, admin: true },
];

// Which employee-page buttons each role sees (spec section 5 role matrix).
const BUTTONS = {
  hr: { 'employee-add-exposure': 1, 'employee-send-offer': 1, 'employee-edit': 1, 'employee-print-record': 1, 'employee-record-check': 0, 'employee-legal-hold': 0 },
  physician: { 'employee-add-exposure': 0, 'employee-send-offer': 0, 'employee-edit': 0, 'employee-print-record': 0, 'employee-record-check': 1, 'employee-legal-hold': 0 },
  auditor: { 'employee-add-exposure': 0, 'employee-send-offer': 0, 'employee-edit': 0, 'employee-print-record': 1, 'employee-record-check': 0, 'employee-legal-hold': 0 },
  admin: { 'employee-add-exposure': 1, 'employee-send-offer': 1, 'employee-edit': 1, 'employee-print-record': 1, 'employee-record-check': 0, 'employee-legal-hold': 1 },
};

test.describe('Journey 1: login and roles', () => {
  test('wrong password is refused', async ({ page }, testInfo) => {
    await page.goto('/#/login');
    await expect(page.getByTestId('login-demo-hint')).toContainText('demo1234!');
    await page.getByTestId('login-username').fill('hr');
    await page.getByTestId('login-password').fill('falsch-123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page.getByTestId('login-error')).toContainText('falsch');
    await expect(page.getByTestId('page-login')).toBeVisible();
    await expect(page.getByTestId('nav-user')).toHaveCount(0);
    await shot(page, testInfo, '01-login-wrong-password');

    // unknown user gets the same answer
    await page.getByTestId('login-username').fill('nobody');
    await page.getByTestId('login-password').fill(PASSWORD);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page.getByTestId('page-login')).toBeVisible();
  });

  for (const r of ROLES) {
    test(`login as ${r.user} shows the ${r.role} navigation and buttons`, async ({ page }, testInfo) => {
      const api = await apiAs('hr');
      const p1001 = await employeeByNo(api, 'P-1001');
      await api.dispose();

      await loginUI(page, r.user);
      await expect(page.getByTestId('nav-role')).toHaveAttribute('data-role', r.role);
      if (r.name) await expect(page.getByTestId('nav-user')).toHaveText(r.name);
      await expect(page.getByTestId('nav-dashboard')).toBeVisible();
      await expect(page.getByTestId('nav-employees')).toBeVisible();
      await expect(page.getByTestId('nav-plan')).toBeVisible();
      await expect(page.getByTestId('nav-audit')).toHaveCount(r.audit ? 1 : 0);
      await expect(page.getByTestId('nav-admin')).toHaveCount(r.admin ? 1 : 0);

      await page.getByTestId('nav-employees').click();
      await expect(page.getByTestId('employees-table')).toBeVisible();
      await expect(page.getByTestId('employees-new')).toHaveCount(['hr', 'admin'].includes(r.role) ? 1 : 0);

      await page.goto(`/#/employees/${p1001.id}`);
      await expect(page.getByTestId('employee-master')).toBeVisible();
      await expect(page.getByTestId('employee-personnel-no')).toHaveText('P-1001');
      for (const [tid, n] of Object.entries(BUTTONS[r.role])) {
        await expect(page.getByTestId(tid), `${r.role}: ${tid}`).toHaveCount(n);
      }
      const checkRows = page.locator('[data-testid^="checks-correct-"]');
      await expect(checkRows).toHaveCount(r.role === 'physician' ? 2 : 0);
      await expect(page.getByTestId('obligations-check-noise-85')).toHaveCount(r.role === 'physician' ? 1 : 0);

      await shot(page, testInfo, `01-login-${r.user}`);

      // Pages the role may not use show "Kein Zugriff".
      if (!r.admin) {
        await page.goto('/#/admin');
        await expect(page.getByTestId('page-admin')).toContainText('Kein Zugriff');
        await expect(page.getByTestId('admin-purge-dry-run')).toHaveCount(0);
      }

      await page.getByTestId('nav-logout').click();
      await expect(page.getByTestId('page-login')).toBeVisible();
      await page.goto('/#/');
      await expect(page.getByTestId('page-login')).toBeVisible();
    });
  }
});
