// Modal form dialogs on <dialog>. One helper for all forms.
import { h, clear } from './ui.js';

// occasion_code -> occasion, so ids read exposure-form-occasion
const slug = (s) => String(s).replace(/_code$/, '').replace(/_/g, '-');

/**
 * openForm({
 *   prefix: 'employee-form',          // data-testid prefix
 *   title, intro?, submitLabel, danger?,
 *   fields: [{ name, label, type, required, value, options, hint, disabled, placeholder,
 *              describe?: (value) => Node }],
 *   onSubmit: async (values) => result // throw to show the error inline
 * }) -> Promise<result | null>  (null when cancelled)
 */
export function openForm(cfg) {
  return new Promise((resolve) => {
    const { prefix } = cfg;
    const inputs = {};
    const errorEl = h('div', { class: 'inline-error', role: 'alert', testid: `${prefix}-error`, hidden: true });

    const rows = cfg.fields.map((f) => {
      const id = `${prefix}-${slug(f.name)}`;
      const common = { id, name: f.name, testid: `${prefix}-${slug(f.name)}`, required: f.required, disabled: f.disabled };
      let input;
      if (f.type === 'select') {
        input = h('select', common,
          f.placeholder !== undefined ? h('option', { value: '' }, f.placeholder) : null,
          (f.options || []).map((o) => h('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
      } else if (f.type === 'textarea') {
        input = h('textarea', { ...common, rows: 3 });
        input.value = f.value ?? '';
      } else if (f.type === 'checkbox') {
        input = h('input', { ...common, type: 'checkbox', required: false });
        input.checked = !!f.value;
      } else {
        input = h('input', { ...common, type: f.type || 'text', autocomplete: f.autocomplete || 'off', placeholder: f.placeholder });
        input.value = f.value ?? '';
      }
      inputs[f.name] = { el: input, field: f };
      const hintId = f.hint ? `${id}-hint` : null;
      if (hintId) input.setAttribute('aria-describedby', hintId);
      const hint = f.hint ? h('p', { class: 'hint', id: hintId }, f.hint) : null;
      let info = null;
      if (f.describe) {
        info = h('div', { class: 'field-info', testid: `${prefix}-${slug(f.name)}-info`, 'aria-live': 'polite' });
        const update = () => { clear(info); const n = f.describe(input.value); if (n) info.appendChild(n); };
        input.addEventListener('change', update);
        update();
      }
      if (f.type === 'checkbox') {
        return h('div', { class: 'field field-check' }, input, h('label', { for: id }, f.label), hint);
      }
      return h('div', { class: 'field' },
        h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
        input, hint, info);
    });

    const submitBtn = h('button', { type: 'submit', class: `btn ${cfg.danger ? 'btn-danger' : 'btn-primary'}`, testid: `${prefix}-submit` }, cfg.submitLabel || 'Speichern');
    const cancelBtn = h('button', { type: 'button', class: 'btn', testid: `${prefix}-cancel` }, 'Abbrechen');
    const titleId = `${prefix}-title`;
    const form = h('form', { method: 'dialog', class: 'dialog-form', novalidate: true },
      h('header', { class: 'dialog-head' }, h('h2', { id: titleId }, cfg.title)),
      h('div', { class: 'dialog-body' }, cfg.intro ? (cfg.intro instanceof Node ? cfg.intro : h('p', { class: 'muted' }, cfg.intro)) : null, rows, errorEl),
      h('footer', { class: 'dialog-foot' }, cancelBtn, submitBtn));
    const dlg = h('dialog', { class: 'dialog', testid: prefix, 'aria-labelledby': titleId }, form);

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      resolve(result);
    };
    cancelBtn.addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorEl.hidden = true;
      // client-side required check with German messages
      for (const { el, field } of Object.values(inputs)) {
        el.removeAttribute('aria-invalid');
        if (field.required && field.type !== 'checkbox' && !String(el.value).trim()) {
          el.setAttribute('aria-invalid', 'true');
          showError(`Bitte füllen Sie das Feld „${field.label}“ aus.`);
          el.focus();
          return;
        }
      }
      const values = {};
      for (const [name, { el, field }] of Object.entries(inputs)) {
        if (field.type === 'checkbox') values[name] = el.checked;
        else {
          const v = String(el.value).trim();
          if (v !== '' || field.keepEmpty) values[name] = v === '' ? null : v;
        }
      }
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      try {
        const result = await cfg.onSubmit(values);
        finish(result ?? true);
      } catch (err) {
        showError(err?.message || 'Speichern fehlgeschlagen.');
      } finally {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
      }
    });

    function showError(msg) {
      errorEl.textContent = msg;
      errorEl.hidden = false;
    }

    document.body.appendChild(dlg);
    dlg.showModal();
    const first = form.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])');
    (first || submitBtn).focus();
  });
}

/** Simple confirmation dialog. Resolves true/false. */
export function confirmDialog({ prefix, title, body, confirmLabel = 'Bestätigen', danger = false, onConfirm }) {
  return openForm({
    prefix, title, intro: body, submitLabel: confirmLabel, danger, fields: [],
    onSubmit: async () => (onConfirm ? (await onConfirm()) ?? true : true),
  });
}
