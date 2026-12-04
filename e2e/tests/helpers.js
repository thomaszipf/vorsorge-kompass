// Shared helpers for the E2E journeys.
const path = require('node:path');
const fs = require('node:fs');
const { expect, request: pwRequest } = require('@playwright/test');

const PASSWORD = 'demo1234!';
const TODAY = process.env.APP_NOW || '2026-12-02';
const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';
const SCREENS = path.join(__dirname, '..', 'results', 'screens');

/** Calendar date arithmetic on YYYY-MM-DD (same rule as the backend). */
function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12 + 12) % 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, dim)).padStart(2, '0')}`;
}
function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
/** 'YYYY-MM-DD' -> 'DD.MM.YYYY' as the UI shows it. */
function de(date) {
  const [y, m, d] = date.split('-');
  return `${d}.${m}.${y}`;
}

/** Unique personnel number for employees that a journey creates itself. */
function uniqueNo(tag) {
  return `E2E-${tag}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

/** Log in through the form. */
async function loginUI(page, username, password = PASSWORD) {
  await page.goto('/#/login');
  await expect(page.getByTestId('page-login')).toBeVisible();
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('page-dashboard')).toBeVisible();
  await expect(page.getByTestId('dashboard-tiles')).toBeVisible();
}

/** An API context with a session cookie of the given user. */
async function apiAs(username, password = PASSWORD) {
  const ctx = await pwRequest.newContext({ baseURL: BASE_URL });
  if (username) {
    const r = await ctx.post('/api/login', { data: { username, password } });
    expect(r.status(), `login ${username}`).toBe(200);
  }
  return ctx;
}

async function json(res, status) {
  const body = await res.text();
  if (status !== undefined) expect(res.status(), `${res.url()} -> ${body}`).toBe(status);
  return body ? JSON.parse(body) : null;
}

/** Full-page screenshot into results/screens/<name>.png, attached to the report. */
async function shot(page, testInfo, name) {
  fs.mkdirSync(SCREENS, { recursive: true });
  const file = path.join(SCREENS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/** Seed employee by personnel number (API). */
async function employeeByNo(api, no) {
  const list = await json(await api.get('/api/employees', { params: { q: no } }), 200);
  const e = list.items.find((x) => x.personnel_no === no);
  expect(e, `employee ${no}`).toBeTruthy();
  return e;
}

/** HR creates an employee with exposures through the API (setup only). */
async function createEmployee(hr, { tag, first = 'Test', last, department = 'Produktion', entry_date, exposures = [] }) {
  const personnel_no = uniqueNo(tag);
  const emp = await json(await hr.post('/api/employees', {
    data: { personnel_no, first_name: first, last_name: last || `E2E ${tag}`, department, entry_date },
  }), 201);
  const xs = [];
  for (const x of exposures) {
    xs.push(await json(await hr.post(`/api/employees/${emp.id}/exposures`, { data: x }), 201));
  }
  return { ...emp, exposures: xs };
}

module.exports = { PASSWORD, TODAY, addMonths, addDays, de, uniqueNo, loginUI, apiAs, json, shot, employeeByNo, createEmployee };
