'use strict';
/* Shared helpers: DOM, formatting, API client, toasts, modals, form builder. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const fmt = {
  num: (n) => String(Number(Number(n || 0).toFixed(3))),
  money: (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  plain: (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  cur: (n, code) => (!code || code === 'USD' ? fmt.money(n) : `${symOf(code)} ${fmt.plain(n)}`),
  dt: (s) => (s ? String(s).slice(0, 16) : ''),
};
const session = { user: null, settings: {}, currencies: [] };   // currencies: every currency; USD is the base (rate 1)
const curActive = () => session.currencies.filter((c) => c.active);
const curOf = (code) => session.currencies.find((c) => c.code === code);
const rateOf = (code) => (code === 'USD' ? 1 : (curOf(code) || {}).rate || 1);
const symOf = (code) => (curOf(code) || {}).symbol || code;
/** Payment methods: cash in every active currency, plus the USD mobile-money wallets. methodOf also describes switched-off currencies (history). */
const MOBILE = { ecocash: 'EcoCash', onemoney: 'OneMoney', innbucks: 'InnBucks' };
function methodOf(key) {
  if (MOBILE[key]) return { label: MOBILE[key], currency: 'USD', mobile: true };
  const m = /^cash_([a-z]{3})$/.exec(key);
  return m ? { label: `Cash (${m[1].toUpperCase()})`, currency: m[1].toUpperCase(), cash: true } : { label: key, currency: 'USD' };
}
const activeMethodKeys = () => [...curActive().map((c) => 'cash_' + c.code.toLowerCase()), ...Object.keys(MOBILE)];
const allMethodKeys = () => [...session.currencies.map((c) => 'cash_' + c.code.toLowerCase()), ...Object.keys(MOBILE)];
async function loadCurrencies() { session.currencies = await api.get('/currencies'); }

const has = (perm) => !!session.user && session.user.permissions.includes(perm);

async function api(method, url, body) {
  const res = await fetch('/api' + url, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/login')) document.dispatchEvent(new Event('session-expired'));
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}
api.get = (u) => api('GET', u);
api.post = (u, b) => api('POST', u, b || {});
api.put = (u, b) => api('PUT', u, b || {});
api.del = (u) => api('DELETE', u);

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
}
const fail = (e) => toast(e.message || String(e), 'error');

/** Open a modal. Returns { el, body, close }. */
function modal({ title, body = '', footer = '', size = '', onClose } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true">
    <div class="modal-head"><h2>${esc(title)}</h2><button class="btn ghost icon" data-close aria-label="Close">×</button></div>
    <div class="modal-body"></div>${footer === false ? '' : '<div class="modal-foot"></div>'}</div>`;
  const bodyEl = $('.modal-body', overlay);
  if (typeof body === 'string') bodyEl.innerHTML = body; else bodyEl.append(body);
  const footEl = $('.modal-foot', overlay);
  if (footEl && footer) { if (typeof footer === 'string') footEl.innerHTML = footer; else footEl.append(footer); }
  let closed = false;
  const close = () => { if (closed) return; closed = true; overlay.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape' && overlay === $$('.overlay').pop()) close(); };
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) overlay._down = true; });
  overlay.addEventListener('click', (e) => { if (e.target === overlay && overlay._down) close(); overlay._down = false; });
  $('[data-close]', overlay).addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  $('#modalRoot').append(overlay);
  const first = $('input:not([type=hidden]), select, textarea', bodyEl);
  if (first && !first.hasAttribute('data-nofocus')) first.focus();
  return { el: overlay, body: bodyEl, foot: footEl, close };
}

function confirmDialog({ title = 'Confirm', message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const m = modal({ title, body: `<p>${esc(message)}</p>`, footer: '', onClose: () => resolve(false) });
    m.foot.innerHTML = `<button class="btn" data-no>Cancel</button><button class="btn ${danger ? 'danger-solid' : 'primary'}" data-yes>${esc(confirmLabel)}</button>`;
    $('[data-no]', m.foot).onclick = () => m.close();
    $('[data-yes]', m.foot).onclick = () => { resolve(true); m.close(); };
    $('[data-yes]', m.foot).focus();
  });
}

function fieldHtml(f, v) {
  const val = v ?? f.default ?? '';
  const req = f.required ? ' required' : '';
  const id = `f_${f.name}`;
  let input;
  if (f.type === 'select') {
    input = `<select name="${f.name}" id="${id}"${req}>${f.required ? '' : '<option value="">—</option>'}${f.options.map((o) =>
      `<option value="${esc(o.value)}"${String(o.value) === String(val) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea name="${f.name}" id="${id}" rows="${f.rows || 3}"${req}>${esc(val)}</textarea>`;
  } else if (f.type === 'checkbox') {
    return `<label class="check ${f.full ? 'full' : ''}"><input type="checkbox" name="${f.name}"${val === 1 || val === true || val === '1' ? ' checked' : ''}> ${esc(f.label)}</label>`;
  } else {
    input = `<input name="${f.name}" id="${id}" type="${f.type || 'text'}" value="${esc(val)}"${req}${f.step ? ` step="${f.step}"` : ''}${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''}${f.autocomplete ? ` autocomplete="${f.autocomplete}"` : ''}>`;
  }
  return `<label class="${f.full ? 'full' : ''}">${esc(f.label)}${f.required ? ' *' : ''}${input}${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}</label>`;
}

/** Form modal. onSubmit(values) may throw; the modal stays open and shows the error. */
function formModal({ title, fields, values = {}, submitLabel = 'Save', size = '', onSubmit }) {
  const form = document.createElement('form');
  form.innerHTML = `<div class="form-grid">${fields.map((f) => fieldHtml(f, values[f.name])).join('')}</div><div class="error hidden" style="margin-top:12px"></div>`;
  const m = modal({ title, body: form, size, footer: `<button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary" data-save>${esc(submitLabel)}</button>` });
  $('[data-cancel]', m.foot).onclick = m.close;
  const save = $('[data-save]', m.foot);
  const submit = async () => {
    if (!form.reportValidity()) return;
    const out = {};
    for (const f of fields) {
      const el = form.elements[f.name];
      if (!el) continue;
      out[f.name] = f.type === 'checkbox' ? (el.checked ? 1 : 0) : el.value;
    }
    save.disabled = true;
    try { await onSubmit(out, m); m.close(); } catch (e) {
      const box = $('.error', form); box.textContent = e.message; box.classList.remove('hidden'); save.disabled = false;
    }
  };
  save.onclick = submit;
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  return m;
}

/** Option lists for selects, cached briefly. */
const lookupCache = {};
async function lookup(what, force) {
  if (!lookupCache[what] || force) lookupCache[what] = await api.get('/lookup/' + what);
  return lookupCache[what];
}
const opts = (rows) => rows.map((r) => ({ value: r.id, label: r.name }));

/** Open a printable receipt/invoice in a new window. */
function openDoc(path) { window.open('/api' + path, '_blank'); }
