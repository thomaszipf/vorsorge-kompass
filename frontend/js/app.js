// Entry point: session bootstrap, header, hash router.
import { h, clear, toast, ROLE_LABEL } from './ui.js';
import { request, setUnauthorizedHandler, resetCaches } from './api.js';
import { session, can } from './session.js';
import { renderLogin } from './page-login.js';
import { renderDashboard } from './page-dashboard.js';
import { renderEmployees } from './page-employees.js';
import { renderEmployee } from './page-employee.js';
import { renderPlan } from './page-plan.js';
import { renderAudit } from './page-audit.js';
import { renderAdmin } from './page-admin.js';

const ROUTES = [
  { re: /^\/login$/, render: renderLogin, public: true, title: 'Anmeldung' },
  { re: /^\/$/, render: renderDashboard, nav: 'dashboard', title: 'Übersicht' },
  { re: /^\/employees$/, render: renderEmployees, nav: 'employees', title: 'Mitarbeitende' },
  { re: /^\/employees\/([^/]+)$/, render: renderEmployee, nav: 'employees', title: 'Mitarbeitende' },
  { re: /^\/plan$/, render: renderPlan, nav: 'plan', title: 'Planung' },
  { re: /^\/audit$/, render: renderAudit, nav: 'audit', title: 'Prüfprotokoll', allow: 'audit.view' },
  { re: /^\/admin$/, render: renderAdmin, nav: 'admin', title: 'Verwaltung', allow: 'admin.view' },
];

const NAV = [
  { key: 'dashboard', href: '#/', label: 'Übersicht' },
  { key: 'employees', href: '#/employees', label: 'Mitarbeitende' },
  { key: 'plan', href: '#/plan', label: 'Planung' },
  { key: 'audit', href: '#/audit', label: 'Prüfprotokoll', allow: 'audit.view' },
  { key: 'admin', href: '#/admin', label: 'Verwaltung', allow: 'admin.view' },
];

function currentPath() {
  const raw = location.hash.replace(/^#/, '') || '/';
  return raw.split('?')[0] || '/';
}

export function navigate(path) {
  if (currentPath() === path) route();
  else location.hash = '#' + path;
}

function goLogin() {
  session.user = null;
  resetCaches();
  if (currentPath() !== '/login') location.hash = '#/login';
  else route();
}

setUnauthorizedHandler(() => {
  if (session.user) toast('Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.', 'info');
  goLogin();
});

function renderHeader(activeNav) {
  const header = document.getElementById('app-header');
  clear(header);
  if (!session.user) { header.hidden = true; return; }
  header.hidden = false;
  const u = session.user;
  header.append(
    h('div', { class: 'header-inner' },
      h('a', { href: '#/', class: 'brand', testid: 'nav-brand' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }),
        h('span', {}, 'Vorsorge-Kompass')),
      h('nav', { class: 'main-nav', 'aria-label': 'Hauptnavigation' },
        h('ul', {}, NAV.filter((n) => !n.allow || can(n.allow)).map((n) =>
          h('li', {}, h('a', {
            href: n.href, testid: `nav-${n.key}`,
            class: n.key === activeNav ? 'active' : null,
            'aria-current': n.key === activeNav ? 'page' : null,
          }, n.label))))),
      h('div', { class: 'user-box' },
        h('span', { class: 'user-name', testid: 'nav-user' }, u.display_name || u.username),
        h('span', { class: 'role-pill', testid: 'nav-role', dataset: { role: u.role } }, ROLE_LABEL[u.role] || u.role),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', testid: 'nav-logout', onclick: logout }, 'Abmelden'))));
}

async function logout() {
  try { await request('POST', '/logout', { noAuthRedirect: true }); } catch { /* session may be gone already */ }
  goLogin();
}

async function route() {
  const path = currentPath();
  const main = document.getElementById('main');
  let match = null;
  let r = null;
  for (const cand of ROUTES) {
    match = cand.re.exec(path);
    if (match) { r = cand; break; }
  }
  if (!r) { location.hash = '#/'; return; }
  if (!r.public && !session.user) { goLogin(); return; }
  if (r.public && session.user && path === '/login') { location.hash = '#/'; return; }

  renderHeader(r.nav);
  document.title = `${r.title} · Vorsorge-Kompass`;
  const container = h('div', { class: 'page', testid: `page-${r.nav || 'login'}` });
  clear(main).appendChild(container);
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);

  if (r.allow && !can(r.allow)) {
    container.append(h('div', { class: 'card' }, h('h1', {}, 'Kein Zugriff'),
      h('p', {}, 'Diese Seite ist für Ihre Rolle nicht freigegeben.')));
    return;
  }
  try {
    await r.render(container, match.slice(1).map(decodeURIComponent), { navigate, onLogin });
  } catch (err) {
    if (err?.status === 401) return;
    container.append(h('div', { class: 'inline-error', role: 'alert', testid: 'page-error' }, err?.message || 'Die Seite konnte nicht geladen werden.'));
  }
}

function onLogin(user) {
  session.user = user;
  resetCaches();
  location.hash = '#/';
}

async function boot() {
  document.getElementById('skip-link')?.addEventListener('click', () => document.getElementById('main').focus());
  try {
    const r = await request('GET', '/me', { noAuthRedirect: true });
    session.user = r?.user || null;
  } catch {
    session.user = null;
  }
  window.addEventListener('hashchange', route);
  route();
}

boot();
