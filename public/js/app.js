// BuildForce SPA bootstrap: login, role-based navigation, hash router, idle timeout, PWA + Android app update notice.
import * as API from './api.js';
import { esc, $, $$, toast, toastError, modal, busy, formData, field, loading, confirmDialog, icon } from './ui.js';

const ROUTES = {
  // staff
  dashboard: () => import('./views/dashboard.js'),
  employees: () => import('./views/employees.js'),
  scanner: () => import('./views/scanner.js'),
  attendance: () => import('./views/attendance.js'),
  projects: () => import('./views/projects.js'),
  payroll: () => import('./views/payroll.js'),
  'cash-advances': () => import('./views/cashAdvances.js'),
  leaves: () => import('./views/leaves.js'),
  reports: () => import('./views/reports.js'),
  announcements: () => import('./views/announcements.js'),
  'activity-logs': () => import('./views/activityLogs.js'),
  settings: () => import('./views/settings.js'),
  // worker
  home: () => import('./views/worker.js'),
  'my-profile': () => import('./views/worker.js'),
  'my-attendance': () => import('./views/worker.js'),
  'my-payroll': () => import('./views/worker.js'),
  'my-projects': () => import('./views/worker.js'),
  'my-announcements': () => import('./views/worker.js'),
  'my-leaves': () => import('./views/worker.js'),
  'get-app': () => import('./views/getApp.js'),
};

const STAFF_NAV = [
  ['dashboard', 'Dashboard', 'dashboard'], ['employees', 'Employees', 'users'], ['scanner', 'QR / Barcode Scanner', 'scan'],
  ['attendance', 'Attendance', 'clock'], ['projects', 'Projects', 'building'], ['payroll', 'Payroll', 'peso'],
  ['cash-advances', 'Cash Advances', 'wallet'], ['leaves', 'Leave Management', 'leave'], ['reports', 'Reports', 'report'],
  ['announcements', 'Announcements', 'megaphone'], ['activity-logs', 'Activity Logs', 'log', 'super_admin'], ['settings', 'Settings', 'settings'],
];
const WORKER_NAV = [
  ['home', 'My Dashboard', 'dashboard'], ['my-profile', 'My Profile & ID', 'card'], ['my-attendance', 'My Attendance', 'clock'],
  ['my-payroll', 'My Payroll', 'peso'], ['my-projects', 'My Projects', 'building'], ['my-announcements', 'Announcements', 'megaphone'],
  ['my-leaves', 'Leave Requests', 'leave'], ['get-app', 'Get the Android App', 'android'],
];

const ctx = { me: null, config: null, cleanup: null };
export const getCtx = () => ctx;
const isStaff = () => ctx.me && ['admin', 'super_admin'].includes(ctx.me.user.role);
export const isSuper = () => ctx.me && ctx.me.user.role === 'super_admin';

async function boot() {
  const root = $('#app');
  try {
    ctx.config = await API.loadConfig();
  } catch (e) {
    root.innerHTML = `<div class="login-box" style="min-height:100vh"><div class="login-card"><div class="alert error"><b>Cannot start the system.</b><br>${esc(e.message)}</div>
      <button class="btn mt" onclick="location.reload()">Retry</button></div></div>`;
    return;
  }
  document.title = `${ctx.config.company.name} — Attendance & Payroll`;
  API.setUnauthorizedHandler(() => { if (ctx.me) { ctx.me = null; toast('Your session has expired. Please sign in again.', 'warn'); showLogin(); } });
  const t = await API.token();
  if (t) {
    try { await loadMe(); return startApp(); } catch (e) { if (e.status !== 401) toastError(e); await API.signOut(); }
  }
  showLogin();
}

async function loadMe() { ctx.me = await API.get('/me'); }

// ----------------------------------------------------------------- login
function showLogin(msg) {
  if (ctx.cleanup) { try { ctx.cleanup(); } catch { /* ignore */ } ctx.cleanup = null; }
  if (ctx.config.needsSetup) return showSetup();
  const c = ctx.config.company;
  const logo = c.logo_url ? `<img src="${esc(c.logo_url)}" alt="">` : `<div class="logo">${esc((c.name || 'B')[0])}</div>`;
  $('#app').innerHTML = `
  <div class="login-page">
    <div class="login-art">
      <div class="stripe"></div>
      <div>
        <h1>Construction Worker<br>Attendance &amp; Payroll</h1>
        <p>QR code and barcode time-in / time-out, automatic payroll in Philippine Peso, projects, leave and reports — built for small construction companies.</p>
        <ul><li>Scan with an Android phone, laptop webcam or USB / Bluetooth scanner</li><li>Daily or hourly wages, overtime, allowances and cash advances</li><li>Workers can view their attendance and payslips</li></ul>
      </div>
      <div class="small" style="color:#94a3b8">Asia/Manila time • ₱ PHP</div>
    </div>
    <div class="login-box">
      <div class="login-card">
        <div class="brand-big">${logo}<div><h2>${esc(c.name)}</h2><div class="muted small">Attendance & Payroll System</div></div></div>
        <h1 style="margin-bottom:4px">Sign in</h1>
        <p class="muted" style="margin-top:0">Use the username and password given by your administrator.</p>
        ${msg ? `<div class="alert info">${esc(msg)}</div>` : ''}
        <form id="login-form" autocomplete="on">
          <div class="field"><label for="lu">Username</label><input id="lu" name="username" autocomplete="username" required autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="e.g. juan"></div>
          <div class="field"><label for="lp">Password</label><input id="lp" name="password" type="password" autocomplete="current-password" required></div>
          <label class="check"><input type="checkbox" id="showpw"> Show password</label>
          <div id="login-err"></div>
          <button class="btn primary lg block" type="submit">Sign in</button>
        </form>
        <p class="small muted mt">Forgot your password? Ask the office administrator to reset it.</p>
        ${/BuildForceAndroid/.test(navigator.userAgent) ? '<p class="small mt"><a href="https://localhost/index.html?reset=1">Change system address</a></p>' : ''}
      </div>
    </div>
  </div>`;
  $('#showpw').addEventListener('change', (e) => { $('#lp').type = e.target.checked ? 'text' : 'password'; });
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const btn = e.target.querySelector('button[type=submit]');
    $('#login-err').innerHTML = '';
    btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      await API.signIn(d.username, d.password);
      await loadMe();
      API.post('/me/login-event', {}, { quiet: true }).catch(() => {});
      if (!location.hash || location.hash === '#/') location.hash = isStaff() ? '#/dashboard' : '#/home';
      startApp();
    } catch (err) {
      await API.signOut();
      $('#login-err').innerHTML = `<div class="alert error">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Sign in';
    }
  });
  $('#lu').focus();
}

// ----------------------------------------------------------------- first-time setup
// Shown only while the system has no Super Admin yet: the owner creates their own account here.
function showSetup() {
  const c = ctx.config.company;
  $('#app').innerHTML = `
  <div class="login-page">
    <div class="login-art">
      <div class="stripe"></div>
      <div>
        <h1>Welcome! Let's set up<br>your system</h1>
        <p>Create the <b>Super Admin / Owner</b> account. This page appears only once — after the owner account exists, everyone signs in normally.</p>
        <ul><li>The owner can do everything: settings, admin accounts, payroll, reports, backup</li><li>After signing in, add admin accounts in Settings → Accounts &amp; Security</li><li>Add workers in Workers — each gets a QR code and barcode</li></ul>
      </div>
      <div class="small" style="color:#94a3b8">Asia/Manila time • ₱ PHP</div>
    </div>
    <div class="login-box">
      <div class="login-card">
        <h1 style="margin-bottom:4px">Create owner account</h1>
        <p class="muted" style="margin-top:0">First-time setup — Super Admin</p>
        <form id="setup-form" autocomplete="off">
          <div class="field"><label for="sc">Company name</label><input id="sc" name="company_name" maxlength="150" value="${esc(c.name || '')}" placeholder="e.g. Dela Cruz Builders"></div>
          <div class="field"><label for="sn">Your full name</label><input id="sn" name="full_name" maxlength="120" required placeholder="e.g. Juan Dela Cruz"></div>
          <div class="field"><label for="su">Username</label><input id="su" name="username" required autocapitalize="none" spellcheck="false" autocomplete="username" pattern="[A-Za-z0-9._\-]{3,40}" title="3-40 letters, numbers, dot, dash or underscore" placeholder="e.g. owner"><div class="hint small muted">You will sign in with this username (not an email).</div></div>
          <div class="field"><label for="sp">Password</label><input id="sp" name="password" type="password" minlength="8" maxlength="72" required autocomplete="new-password"><div class="hint small muted">At least 8 characters.</div></div>
          <div class="field"><label for="sp2">Confirm password</label><input id="sp2" name="password2" type="password" minlength="8" maxlength="72" required autocomplete="new-password"></div>
          ${ctx.config.setupCodeRequired ? '<div class="field"><label for="sk">Setup code</label><input id="sk" name="setup_code" required autocomplete="off"><div class="hint small muted">The SETUP_CODE value set in Vercel.</div></div>' : ''}
          <label class="check"><input type="checkbox" id="showpw"> Show password</label>
          <div id="setup-err"></div>
          <button class="btn primary lg block" type="submit">Create owner account</button>
        </form>
      </div>
    </div>
  </div>`;
  $('#showpw').addEventListener('change', (e) => { $('#sp').type = $('#sp2').type = e.target.checked ? 'text' : 'password'; });
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const err = (m) => { $('#setup-err').innerHTML = `<div class="alert error">${esc(m)}</div>`; };
    $('#setup-err').innerHTML = '';
    if (d.password !== d.password2) return err('The two passwords do not match');
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Creating account…';
    try {
      const r = await fetch('/api/setup/owner', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ company_name: d.company_name, full_name: d.full_name, username: d.username, password: d.password, setup_code: d.setup_code }) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 409 && /already exists/.test(out.error || '')) { ctx.config.needsSetup = false; return showLogin(out.error); }
        throw new Error(out.error || 'Could not create the account');
      }
      ctx.config.needsSetup = false;
      if (d.company_name) { ctx.config.company.name = d.company_name; document.title = `${d.company_name} — Attendance & Payroll`; }
      await API.signIn(d.username, d.password);
      await loadMe();
      location.hash = '#/dashboard';
      startApp();
      toast('Owner account created. Welcome!', 'success');
    } catch (ex) {
      err(ex.message);
      btn.disabled = false; btn.textContent = 'Create owner account';
    }
  });
  $('#sn').focus();
}

// ----------------------------------------------------------------- shell
function startApp() {
  const me = ctx.me;
  const c = me.company;
  const nav = (isStaff() ? STAFF_NAV : WORKER_NAV).filter((n) => !n[3] || me.user.role === n[3]);
  const logo = c.logo_url ? `<img src="${esc(c.logo_url)}" alt="">` : `<div class="logo">${esc((c.name || 'B')[0])}</div>`;
  $('#app').innerHTML = `
  <div class="layout">
    <aside class="sidebar" id="sidebar">
      <div class="brand">${logo}<div><div class="name">${esc(c.name)}</div><div class="sub">Attendance & Payroll</div></div></div>
      <nav class="nav" id="nav">
        ${nav.map(([r, t, i]) => `<a href="#/${r}" data-route="${r}">${icon(i)}<span>${esc(t)}</span>${r === 'leaves' ? '<span class="badge-count hidden" id="leave-count"></span>' : ''}</a>`).join('')}
        <div class="nav-sep"></div>
        <a href="#" id="logout-link">${icon('logout')}<span>Logout</span></a>
      </nav>
      <div class="sidebar-foot">
        <div class="who">${esc(me.user.full_name)}</div>
        <div>${esc(me.user.role.replace('_', ' ').toUpperCase())} • @${esc(me.user.username)}</div>
        <a href="#" id="pw-link" style="color:#fdba74">Change password</a>
      </div>
    </aside>
    <div class="backdrop" id="backdrop"></div>
    <div class="main">
      <div id="banners"></div>
      <header class="topbar">
        <button class="menu-btn" id="menu-btn" aria-label="Menu">${icon('menu')}</button>
        <div class="title" id="page-title"></div>
        <span class="small muted hide-sm" id="clock"></span>
      </header>
      <main class="content" id="view"></main>
    </div>
  </div>`;
  $('#menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  $('#backdrop').addEventListener('click', () => document.body.classList.remove('nav-open'));
  $('#logout-link').addEventListener('click', async (e) => {
    e.preventDefault();
    if (await confirmDialog('Do you want to sign out?', { ok: 'Logout' })) logout();
  });
  $('#pw-link').addEventListener('click', (e) => { e.preventDefault(); changePassword(); });
  startClock();
  startIdleTimer(me.session_timeout_minutes || 120);
  renderBanners();
  window.removeEventListener('hashchange', route);
  window.addEventListener('hashchange', route);
  route();
  if (isStaff()) refreshLeaveCount();
}

export async function logout(msg) {
  await API.signOut();
  ctx.me = null;
  location.hash = '';
  showLogin(msg);
}

let clockTimer;
function startClock() {
  clearInterval(clockTimer);
  const tick = () => { const el = $('#clock'); if (el) el.textContent = new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PHT'; };
  tick(); clockTimer = setInterval(tick, 15000);
}

let idleTimer;
function startIdleTimer(minutes) {
  const reset = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (ctx.me && !location.hash.startsWith('#/scanner')) logout('You were signed out after a period of inactivity.'); }, minutes * 60000); };
  ['click', 'keydown', 'touchstart', 'mousemove'].forEach((ev) => document.addEventListener(ev, debounceReset, { passive: true }));
  let last = 0;
  function debounceReset() { const n = Date.now(); if (n - last > 5000) { last = n; reset(); } }
  reset();
}

export async function refreshLeaveCount() {
  try {
    const rows = await API.get('/leaves?status=pending', { quiet: true });
    const el = $('#leave-count');
    if (el) { el.textContent = rows.length; el.classList.toggle('hidden', !rows.length); }
  } catch { /* ignore */ }
}

async function renderBanners() {
  const box = $('#banners');
  if (!box) return;
  let html = '';
  const br = ctx.me.backup_reminder;
  if (br) html += `<div class="banner warn">${icon('database')}<span><b>Backup reminder:</b> ${br.last_backup_at ? `last backup was ${br.days_since} day(s) ago` : 'no backup has been downloaded yet'}.</span><a class="btn sm" href="#/settings?tab=backup">Back up now</a></div>`;
  // Android app update notice
  const m = /BuildForceAndroid\/(\d+\.\d+\.\d+)/.exec(navigator.userAgent);
  if (m) {
    try {
      const v = await API.get('/app-version', { quiet: true });
      if (v.latest && cmp(v.latest.version, m[1]) > 0) {
        html += `<div class="banner info">${icon('android')}<span><b>Update available:</b> version ${esc(v.latest.version)} of the Android app is ready (you have ${esc(m[1])}).</span><a class="btn sm primary" href="${esc(v.download_url || v.latest.apk_url)}" target="_blank" rel="noopener">Download update</a></div>`;
      }
    } catch { /* ignore */ }
  }
  box.innerHTML = html;
}
export const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; return 0; };

// ----------------------------------------------------------------- router
export function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || '', id: parts[1] || null, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
export function setQuery(q) {
  const { name, id } = parseHash();
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== null && v !== undefined && v !== '')).toString();
  history.replaceState(null, '', `#/${name}${id ? '/' + id : ''}${s ? '?' + s : ''}`);
}

async function route() {
  if (!ctx.me) return;
  document.body.classList.remove('nav-open');
  document.querySelectorAll('.modal-bg').forEach((m) => m.remove()); // close dialogs left open on navigation
  const r = parseHash();
  const def = isStaff() ? 'dashboard' : 'home';
  const staffOnly = STAFF_NAV.map((n) => n[0]);
  let name = r.name;
  if (!ROUTES[name] || (!isStaff() && staffOnly.includes(name)) || (isStaff() && name !== 'get-app' && !staffOnly.includes(name)) || (name === 'activity-logs' && !isSuper())) {
    location.replace(`#/${def}`);
    return;
  }
  $$('#nav a[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === name));
  const navItem = [...STAFF_NAV, ...WORKER_NAV].find((n) => n[0] === name);
  $('#page-title').textContent = navItem ? navItem[1] : '';
  if (ctx.cleanup) { try { ctx.cleanup(); } catch { /* ignore */ } ctx.cleanup = null; }
  const view = $('#view');
  view.innerHTML = loading();
  try {
    const mod = await ROUTES[name]();
    const token = Symbol('render');
    ctx.renderToken = token;
    const cleanup = await mod.render(view, { ...r, name }, ctx);
    if (ctx.renderToken === token && typeof cleanup === 'function') ctx.cleanup = cleanup;
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="card"><div class="alert error"><b>Could not load this page.</b><br>${esc(e.message)}</div><button class="btn mt" onclick="location.reload()">Reload</button></div>`;
  }
  window.scrollTo(0, 0);
}
export const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ----------------------------------------------------------------- change password
export function changePassword() {
  const min = ctx.me.min_password_length || 8;
  const m = modal({
    title: 'Change password',
    body: `<form id="pw-form" class="form-grid" style="grid-template-columns:1fr">
      ${field('Current password', '<input type="password" name="current_password" required autocomplete="current-password">', { req: true })}
      ${field('New password', `<input type="password" name="new_password" required minlength="${min}" autocomplete="new-password">`, { req: true, hint: `At least ${min} characters` })}
      ${field('Confirm new password', '<input type="password" name="confirm" required autocomplete="new-password">', { req: true })}
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="pw-save">Save password</button>',
  });
  $('#pw-save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const d = formData($('#pw-form', m.el));
    if (!d.current_password || !d.new_password) throw new Error('Please fill in all fields');
    if (d.new_password !== d.confirm) throw new Error('New passwords do not match');
    await API.post('/me/password', { current_password: d.current_password, new_password: d.new_password });
    m.close(); toast('Password changed successfully', 'success');
  }));
}

// ----------------------------------------------------------------- PWA
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (document.querySelector('.install-btn') || /BuildForceAndroid/.test(navigator.userAgent)) return;
  const b = document.createElement('button');
  b.className = 'btn navy install-btn no-print';
  b.innerHTML = `${icon('download')} Install app`;
  b.addEventListener('click', async () => { b.remove(); deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; });
  document.body.appendChild(b);
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

boot();
