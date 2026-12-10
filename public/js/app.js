'use strict';
/* App shell: authentication, navigation, routing. */

const GROUP_ORDER = ['', 'Sales', 'Inventory', 'People', 'Admin'];
let currentCleanup = null;

function buildNav() {
  const items = Object.entries(PAGES).filter(([, p]) => !p.perm || has(p.perm));
  const groups = {};
  items.forEach(([k, p]) => (groups[p.group || ''] ||= []).push([k, p]));
  $('#nav').innerHTML = GROUP_ORDER.filter((g) => groups[g]).map((g) =>
    (g ? `<div class="group">${g}</div>` : '') + groups[g].map(([k, p]) => `<a href="#/${k}" data-k="${k}"><span class="ic">${p.icon}</span>${esc(p.title)}</a>`).join('')).join('');
}

async function route() {
  if (!session.user) return;
  const key = (location.hash.replace(/^#\//, '') || 'dashboard').split('?')[0];
  const page = PAGES[key] && (!PAGES[key].perm || has(PAGES[key].perm)) ? PAGES[key] : PAGES.dashboard;
  const k = PAGES[key] === page ? key : 'dashboard';
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.k === k));
  $('#pageTitle').textContent = page.title;
  $('#sidebar').classList.remove('open');
  document.body.classList.remove('pos-mode');
  const view = $('#view');
  const holder = document.createElement('div'); // fresh node per page so listeners never pile up
  view.replaceChildren(holder);
  try { await page.render(holder); } catch (e) { holder.innerHTML = `<div class="card error">${esc(e.message)}</div>`; }
}

async function startApp(user) {
  session.user = user;
  session.settings = await api.get('/settings');
  await loadCurrencies();
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#brandName').textContent = session.settings.business_name;
  $('#userBox').textContent = `${user.full_name} · ${roleName(user.role)}${user.work_area ? ' · ' + user.work_area : ''}`;
  $('#appVersion').textContent = `Version ${session.settings.app_version}`;
  buildNav();
  if (!location.hash) location.hash = user.role === 'kitchen' ? '#/kitchen' : '#/dashboard';
  await route();
  if (user.must_change) changePassword(true);
}

async function loadWorkAreas() {
  const sel = $('#loginForm [name=work_area]');
  if (sel.options.length > 1) return;
  try {
    (await api.get('/auth/work-areas')).forEach((a) => sel.add(new Option(a, a)));
    try { sel.value = localStorage.getItem('work_area') || ''; } catch {}
  } catch {}
}

function showLogin() {
  loadWorkAreas();
  session.user = null;
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#loginForm').reset();
  $('#loginForm [name=username]').focus();
}

function changePassword(forced) {
  formModal({
    title: forced ? 'Choose a new password to continue' : 'Change password', submitLabel: 'Update password',
    fields: [
      { name: 'current', label: 'Current password', type: 'password', required: true, full: true, autocomplete: 'current-password' },
      { name: 'password', label: 'New password (min 8 characters)', type: 'password', required: true, full: true, autocomplete: 'new-password' },
    ],
    onSubmit: async (v) => { await api.post('/auth/password', v); toast('Password updated', 'ok'); },
  });
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const box = $('#loginError');
  box.classList.add('hidden');
  const f = e.target;
  try {
    const user = await api.post('/auth/login', { username: f.username.value, password: f.password.value, work_area: f.work_area.value });
    try { localStorage.setItem('work_area', f.work_area.value); } catch {}
    await startApp(user);
  } catch (err) { box.textContent = err.message; box.classList.remove('hidden'); }
});
$('#logoutBtn').onclick = async () => { await api.post('/auth/logout').catch(() => {}); location.hash = ''; showLogin(); };
$('#pwBtn').onclick = () => changePassword(false);
$('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
document.addEventListener('session-expired', () => { if (session.user) { showLogin(); toast('Your session has expired — please sign in again', 'error'); } });
document.addEventListener('settings-changed', () => { $('#brandName').textContent = session.settings.business_name; });
window.addEventListener('hashchange', route);

(async () => {
  loadTheme();
  try {
    const me = await api.get('/auth/me');
    if (me) await startApp(me); else showLogin();
  } catch { showLogin(); }
})();
