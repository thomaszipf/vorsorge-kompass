import { h } from './ui.js';
import { request } from './api.js';

export async function renderLogin(container, _params, ctx) {
  const err = h('div', { class: 'inline-error', role: 'alert', testid: 'login-error', hidden: true });
  const user = h('input', { id: 'login-username', name: 'username', type: 'text', autocomplete: 'username', required: true, testid: 'login-username' });
  const pass = h('input', { id: 'login-password', name: 'password', type: 'password', autocomplete: 'current-password', required: true, testid: 'login-password' });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block', testid: 'login-submit' }, 'Anmelden');

  const form = h('form', { class: 'login-form', novalidate: true, testid: 'login-form' },
    h('div', { class: 'field' }, h('label', { for: 'login-username' }, 'Benutzername'), user),
    h('div', { class: 'field' }, h('label', { for: 'login-password' }, 'Passwort'), pass),
    err,
    submit);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    if (!user.value.trim() || !pass.value) {
      err.textContent = 'Bitte geben Sie Benutzername und Passwort ein.';
      err.hidden = false;
      return;
    }
    submit.disabled = true;
    try {
      const r = await request('POST', '/login', { body: { username: user.value.trim(), password: pass.value }, noAuthRedirect: true });
      ctx.onLogin(r.user);
    } catch (ex) {
      err.textContent = ex.status === 401 ? (ex.serverMessage || 'Benutzername oder Passwort ist falsch.') : ex.message;
      err.hidden = false;
      pass.value = '';
      pass.focus();
    } finally {
      submit.disabled = false;
    }
  });

  container.classList.add('login-page');
  container.append(
    h('div', { class: 'login-card card' },
      h('div', { class: 'login-brand' },
        h('span', { class: 'brand-mark brand-mark-lg', 'aria-hidden': 'true' }),
        h('div', {}, h('h1', {}, 'Vorsorge-Kompass'), h('p', { class: 'muted' }, 'Arbeitsmedizinische Vorsorge nach ArbMedVV planen und nachweisen'))),
      form,
      h('aside', { class: 'demo-hint', testid: 'login-demo-hint', 'aria-label': 'Demo-Zugänge' },
        h('strong', {}, 'Demo-Zugänge'),
        h('p', {}, 'Benutzer ', h('code', {}, 'admin'), ', ', h('code', {}, 'hr'), ', ', h('code', {}, 'doc'), ', ', h('code', {}, 'audit'),
          ' – Passwort ', h('code', {}, 'demo1234!')),
        h('p', { class: 'muted small' }, 'Nur fiktive Testdaten.'))));
  user.focus();
}
