import * as API from '../api.js';
import { getCtx, isSuper, setQuery, logout } from '../app.js';
import {
  esc, $, $$, peso, fmtDate, fmtDateTime, badge, table, icon, modal, confirmDialog, askReason, toast, busy, formData, options, field, label, bytes,
  loading, empty, resizeImage, debounce,
} from '../ui.js';
import { apkPanel, INSTALL_STEPS } from './getApp.js';
import { resetPasswordModal } from './employees.js';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TABS = [['company', 'Company'], ['attendance', 'Attendance rules'], ['payroll', 'Payroll rules'], ['codes', 'QR & Barcode'], ['mobile', 'Mobile App / APK'], ['accounts', 'Accounts & Security'], ['backup', 'Backup & Restore']];

let S = null;
export async function render(el, route) {
  S = await API.get('/settings');
  const tabs = TABS.filter(([k]) => k !== 'backup' || isSuper());
  const tab = tabs.some(([k]) => k === route.query.tab) ? route.query.tab : 'company';
  el.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>${isSuper() ? 'Company configuration. Changes are recorded in the activity log.' : 'You can view the configuration. Only the Super Admin / Owner can change company-wide settings.'}</p></div></div>
    <div class="tabs" id="tabs">${tabs.map(([k, t]) => `<button data-t="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div><div id="sbody" class="settings-section"></div>`;
  const show = (t) => {
    $$('#tabs button', el).forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    setQuery({ tab: t });
    const box = $('#sbody', el); box.innerHTML = loading();
    ({ company, attendance, payroll, codes, mobile, accounts, backup })[t](box);
  };
  $$('#tabs button', el).forEach((b) => b.addEventListener('click', () => show(b.dataset.t)));
  show(tab);
}

const ro = () => (isSuper() ? '' : 'disabled');
const roNote = () => (isSuper() ? '' : '<div class="alert info readonly-note">Read-only: only the Super Admin / Owner can change these settings.</div>');
const saveBtn = (id = 'save') => (isSuper() ? `<div class="mt"><button class="btn primary" id="${id}">${icon('check')} Save changes</button></div>` : '');
async function save(section, form, btn, transform = (d) => d) {
  if (!form.reportValidity()) return;
  await busy(btn, async () => { S[section] = await API.put(`/settings/${section}`, transform(formData(form))); toast('Settings saved', 'success'); });
}
const chk = (name, checked, text) => `<label class="check field full"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} ${ro()}> ${text}</label>`;

// ---------------------------------------------------------------- company
function company(box) {
  const c = S.company;
  box.innerHTML = `<div class="card">${roNote()}<h3>Company information</h3><p class="small muted">Shown on payslips, ID cards, reports and the login screen.</p>
    <div class="row mt mb" style="align-items:center;gap:16px">
      <div class="logo-preview">${c.logo_url ? `<img src="${esc(c.logo_url)}" alt="Logo">` : icon('building')}</div>
      ${isSuper() ? `<div class="btn-group"><label class="btn">${icon('upload')} Upload logo<input type="file" id="logo" accept="image/png,image/jpeg,image/webp" hidden></label>${c.logo_url ? '<button class="btn" id="rmlogo">Remove</button>' : ''}</div>` : ''}</div>
    <form id="cf" class="form-grid">
      ${field('Company name', `<input name="name" required maxlength="150" value="${esc(c.name)}" ${ro()}>`, { req: true, full: true })}
      ${field('Address', `<input name="address" maxlength="255" value="${esc(c.address)}" ${ro()}>`, { full: true })}
      ${field('Contact number', `<input name="contact_number" maxlength="50" value="${esc(c.contact_number)}" ${ro()}>`)}
      ${field('Email', `<input type="email" name="email" maxlength="120" value="${esc(c.email)}" ${ro()}>`)}
      ${field('Business registration (DTI/SEC)', `<input name="registration" maxlength="255" value="${esc(c.registration)}" ${ro()}>`)}
      ${field('TIN', `<input name="tin" maxlength="40" value="${esc(c.tin)}" ${ro()}>`)}
    </form>${saveBtn()}</div>`;
  $('#save', box)?.addEventListener('click', (e) => save('company', $('#cf', box), e.currentTarget));
  $('#logo', box)?.addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    await busy(null, async () => { const logo = await resizeImage(file, 512, 0.9); const r = await API.post('/settings/logo', { logo }); S.company.logo_url = r.logo_url; toast('Logo updated', 'success'); company(box); });
  });
  $('#rmlogo', box)?.addEventListener('click', () => busy(null, async () => { await API.del('/settings/logo'); S.company.logo_url = null; toast('Logo removed', 'success'); company(box); }));
}

// ---------------------------------------------------------------- attendance
function attendance(box) {
  const a = S.attendance;
  box.innerHTML = `<div class="card">${roNote()}<h3>Standard schedule</h3><p class="small muted">Default for workers without a specific work schedule (manage shifts in Attendance → Work schedules).</p>
    <form id="af" class="form-grid g3">
      ${field('Standard time in', `<input type="time" name="time_in" required value="${esc(a.time_in)}" ${ro()}>`, { req: true })}
      ${field('Standard time out', `<input type="time" name="time_out" required value="${esc(a.time_out)}" ${ro()}>`, { req: true })}
      ${field('Break (minutes)', `<input type="number" name="break_minutes" min="0" max="240" value="${a.break_minutes}" ${ro()}>`, { hint: 'Deducted when 5+ hours worked' })}
      ${field('Grace period (minutes)', `<input type="number" name="grace_minutes" min="0" max="120" value="${a.grace_minutes}" ${ro()}>`, { hint: 'Late only after this' })}
      ${field('Required working hours', `<input type="number" step="0.5" name="required_hours" min="1" max="24" value="${a.required_hours}" ${ro()}>`)}
      ${field('Half-day if worked less than (hrs)', `<input type="number" step="0.5" name="half_day_threshold_hours" min="1" max="12" value="${a.half_day_threshold_hours}" ${ro()}>`, { hint: 'Counts as 0.5 paid day' })}
      <div class="field full"><label>Rest days</label><div class="row">${DOW.map((d, i) => `<label class="check"><input type="checkbox" name="rest_days" data-array value="${i}" ${a.rest_days.includes(i) ? 'checked' : ''} ${ro()}> ${d}</label>`).join('')}</div></div>
      <h3 class="field full mt">Overtime</h3>
      ${chk('overtime_enabled', a.overtime_enabled, 'Overtime is allowed')}
      ${chk('overtime_requires_approval', a.overtime_requires_approval, 'Overtime is paid only after an admin approves it')}
      ${field('Minimum overtime (minutes)', `<input type="number" name="overtime_min_minutes" min="0" max="240" value="${a.overtime_min_minutes}" ${ro()}>`, { hint: 'Extra time below this is not OT. OT counts in 15-min blocks' })}
      <h3 class="field full mt">Scanner rules</h3>
      ${field('Default scanner mode', `<select name="scanner_mode" ${ro()}>${options([{ id: 'auto', name: 'Automatic (TIME IN then TIME OUT)' }, { id: 'time_in', name: 'TIME IN only' }, { id: 'time_out', name: 'TIME OUT only' }], a.scanner_mode)}</select>`)}
      ${field('Double-scan cooldown (seconds)', `<input type="number" name="scan_cooldown_seconds" min="5" max="3600" value="${a.scan_cooldown_seconds}" ${ro()}>`, { hint: 'Blocks accidental repeated scans' })}
      ${field('Maximum shift length (hours)', `<input type="number" name="max_shift_hours" min="8" max="24" value="${a.max_shift_hours}" ${ro()}>`, { hint: 'An older open TIME IN must be corrected by an admin' })}
    </form>${saveBtn()}</div>`;
  $('#save', box)?.addEventListener('click', (e) => save('attendance', $('#af', box), e.currentTarget, (d) => ({ ...d, rest_days: d.rest_days || [] })));
}

// ---------------------------------------------------------------- payroll
function payroll(box) {
  const p = S.payroll;
  box.innerHTML = `<div class="card">${roNote()}<h3>Payroll rules</h3>
    <div class="alert info mb"><b>Formula:</b> Basic Pay = Daily Wage × Paid Days Worked (hourly workers: regular hours × rate). Net Pay = Basic + Overtime + Allowances + Bonuses − Deductions. Absent days are simply not paid — they are never deducted a second time.</div>
    <form id="pf" class="form-grid g3">
      ${field('Payroll schedule', `<select name="schedule" ${ro()}>${options([{ id: 'weekly', name: 'Weekly' }, { id: 'semi_monthly', name: 'Semi-monthly' }, { id: 'monthly', name: 'Monthly' }, { id: 'daily', name: 'Daily' }], p.schedule)}</select>`)}
      ${field('Default daily wage (₱)', `<input type="number" step="0.01" name="default_daily_wage" min="0" value="${p.default_daily_wage}" ${ro()}>`, { hint: 'Pre-filled for new workers' })}
      ${field('Overtime rate multiplier', `<input type="number" step="0.01" name="default_overtime_multiplier" min="1" max="5" value="${p.default_overtime_multiplier}" ${ro()}>`, { hint: 'OT pay = hourly rate × this × OT hours' })}
      ${field('Regular holiday multiplier', `<input type="number" step="0.01" name="regular_holiday_multiplier" min="1" max="5" value="${p.regular_holiday_multiplier}" ${ro()}>`, { hint: 'Pay when working on a regular holiday' })}
      ${field('Special holiday multiplier', `<input type="number" step="0.01" name="special_holiday_multiplier" min="1" max="5" value="${p.special_holiday_multiplier}" ${ro()}>`)}
      ${field('Default allowance per day (₱)', `<input type="number" step="0.01" name="default_allowance_per_day" min="0" value="${p.default_allowance_per_day}" ${ro()}>`)}
      ${field('Default deduction per payroll (₱)', `<input type="number" step="0.01" name="default_deduction_per_payroll" min="0" value="${p.default_deduction_per_payroll}" ${ro()}>`)}
      ${field('Default deduction label', `<input name="default_deduction_label" maxlength="80" value="${esc(p.default_deduction_label)}" placeholder="e.g. SSS / PhilHealth / Pag-IBIG" ${ro()}>`)}
      <div></div>
      ${chk('pay_approved_paid_leave', p.pay_approved_paid_leave, 'Pay approved leave marked "with pay" (adds daily wage per leave day)')}
      ${chk('late_deduction_enabled', p.late_deduction_enabled, 'Deduct late minutes (per-minute rate) — daily-rate workers')}
      ${chk('undertime_deduction_enabled', p.undertime_deduction_enabled, 'Deduct undertime / early-out minutes — daily-rate workers')}
    </form>${saveBtn()}</div>`;
  $('#save', box)?.addEventListener('click', (e) => save('payroll', $('#pf', box), e.currentTarget));
}

// ---------------------------------------------------------------- QR & barcode
async function codes(box) {
  const emps = await API.get('/employees');
  box.innerHTML = `<div class="card"><h3>Employee QR codes &amp; barcodes</h3>
    <p class="small muted">Each worker has a unique random code (not their name or ID) encoded both as a QR code and a Code-128 barcode. Regenerating a code makes the old ID card stop working.</p>
    <div class="filters mt"><input type="search" id="q" placeholder="Search workers…"><button class="btn" id="cards">${icon('card')} Print ID cards (selected)</button></div>
    <div id="cl"></div></div>
    <div class="card mt">${roNote()}<h3>ID card design</h3><p class="small muted" style="margin-top:0">Used for every printed ID card. Each card has a front and a back (9 portrait or 8 landscape cards per A4 page).</p>
      <form id="df" class="id-styles">${[['official', 'Official', 'Portrait • government-style'], ['modern', 'Modern', 'Portrait • round photo'], ['classic', 'Classic', 'Portrait • construction stripes'], ['landscape', 'Landscape', 'Horizontal • like a company ID']].map(([v, t, d]) => `
        <label class="id-style ${S.codes.id_card_style === v ? 'on' : ''}"><input type="radio" name="id_card_style" value="${v}" ${S.codes.id_card_style === v ? 'checked' : ''} ${ro() ? 'disabled' : ''}>
          <span class="img"><img src="/img/id-${v}.png" alt="${t} ID card design" loading="lazy"></span><b>${t}</b><span class="small muted">${d}</span></label>`).join('')}</form>
      ${saveBtn('save-style')}</div>
    <div class="card mt">${roNote()}<h3>Employee ID format</h3><form id="cf" class="row"><div class="field"><label>Employee ID prefix</label><input name="id_prefix" required pattern="[A-Z]{1,5}" maxlength="5" value="${esc(S.codes.id_prefix)}" style="width:120px" ${ro()}></div>
      <span class="small muted">New workers get IDs like <b>${esc(S.codes.id_prefix)}-0001</b>. Existing IDs are not changed.</span></form>${saveBtn('save-prefix')}</div>`;
  const sel = new Set();
  const draw = () => {
    const q = $('#q', box).value.toLowerCase();
    const list = emps.filter((e) => !q || `${e.full_name} ${e.employee_code}`.toLowerCase().includes(q));
    $('#cl', box).innerHTML = table([
      { label: '', labelHtml: '<input type="checkbox" id="all">', render: (e) => `<input type="checkbox" data-s="${e.id}" ${sel.has(e.id) ? 'checked' : ''}>` },
      { label: 'Worker', render: (e) => `<b>${esc(e.full_name)}</b><div class="small muted">${esc(e.employee_code)} • ${esc(e.position_name || '—')}</div>` },
      { label: 'Scan code', render: (e) => `<code>${esc(e.scan_code)}</code>`, cls: 'hide-sm' },
      { label: 'Status', render: (e) => badge(e.status) },
      { label: '', render: (e) => `<div class="btn-group"><button class="btn sm" data-qr="${e.id}">${icon('download')} QR</button><button class="btn sm" data-bc="${e.id}">${icon('download')} Barcode</button><button class="btn sm" data-card="${e.id}">${icon('card')} ID</button><button class="btn sm" data-re="${e.id}">${icon('refresh')} Regenerate</button></div>` },
    ], list, { emptyTitle: 'No workers' });
    $('#all', box)?.addEventListener('change', (ev) => { list.forEach((e) => (ev.target.checked ? sel.add(e.id) : sel.delete(e.id))); draw(); });
    $$('[data-s]', box).forEach((c) => c.addEventListener('change', () => (c.checked ? sel.add(Number(c.dataset.s)) : sel.delete(Number(c.dataset.s)))));
    $$('[data-qr]', box).forEach((b) => b.addEventListener('click', () => busy(b, () => API.download(`/employees/${b.dataset.qr}/qr.png?download=1`))));
    $$('[data-bc]', box).forEach((b) => b.addEventListener('click', () => busy(b, () => API.download(`/employees/${b.dataset.bc}/barcode.png?download=1`))));
    $$('[data-card]', box).forEach((b) => b.addEventListener('click', () => busy(b, () => API.openPdf('/employees/id-cards', { method: 'POST', body: { employee_ids: [Number(b.dataset.card)] } }))));
    $$('[data-re]', box).forEach((b) => b.addEventListener('click', async () => {
      const e = emps.find((x) => String(x.id) === b.dataset.re);
      const reason = await askReason(`Generate a new QR code and barcode for ${e.full_name}? The current ID card will stop working.`, { title: 'Regenerate code', ok: 'Regenerate', danger: true, placeholder: 'e.g. Lost ID card' });
      if (!reason) return;
      busy(b, async () => { const r = await API.post(`/employees/${e.id}/regenerate-code`, { reason }); e.scan_code = r.scan_code || e.scan_code; toast('New code generated — print a new ID card', 'success'); codes(box); });
    }));
  };
  $('#q', box).addEventListener('input', debounce(draw, 200));
  $('#cards', box).addEventListener('click', (e) => {
    const ids = sel.size ? [...sel] : emps.filter((x) => x.status === 'active').map((x) => x.id);
    if (!ids.length) return toast('No workers selected', 'error');
    busy(e.currentTarget, () => API.openPdf('/employees/id-cards', { method: 'POST', body: { employee_ids: ids.slice(0, 200) } }));
  });
  $('#save-prefix', box)?.addEventListener('click', (e) => save('codes', $('#cf', box), e.currentTarget));
  $$('#df input', box).forEach((r) => r.addEventListener('change', () => $$('.id-style', box).forEach((l) => l.classList.toggle('on', l.contains(r) && r.checked))));
  $('#save-style', box)?.addEventListener('click', (e) => save('codes', $('#df', box), e.currentTarget));
  draw();
}

// ---------------------------------------------------------------- mobile / APK
async function mobile(box) {
  const m = await API.get('/mobile');
  const s = m.settings;
  box.innerHTML = `
    <div class="card"><div class="row between"><h3>Mobile Application / APK Installation</h3><button class="btn" id="check">${icon('refresh')} Check for updates</button></div>
      <p class="small muted">${s.latest_check_at ? `Last checked ${fmtDateTime(s.latest_check_at)}` : 'Not checked yet'} • versions come from GitHub Releases (<code>${esc(s.github_repo || 'not configured')}</code>).</p>
      <div id="apk" class="mt"></div></div>
    <div class="card mt">${roNote()}<h3>Download source</h3>
      <form id="mf" class="form-grid">
        ${field('GitHub repository', `<input name="github_repo" placeholder="owner/repository" maxlength="140" value="${esc(s.github_repo)}" ${ro()}>`, { hint: 'The repo whose Releases contain the APK. Uses the GitHub Releases API.' })}
        ${field('APK file name in the release', `<input name="apk_asset_name" maxlength="100" value="${esc(s.apk_asset_name)}" ${ro()}>`, { hint: 'Attach a file with exactly this name to each release' })}
        ${field('Custom download URL (optional)', `<input name="apk_download_url" type="url" placeholder="https://…" maxlength="500" value="${esc(s.apk_download_url)}" ${ro()}>`, { full: true, hint: 'Overrides the GitHub link. Leave empty to use https://github.com/<repo>/releases/latest/download/<file>' })}
      </form>${saveBtn()}
      <p class="small muted mt">Current download link: ${m.download_url ? `<a href="${esc(m.download_url)}" target="_blank" rel="noopener">${esc(m.download_url)}</a>` : '<i>none</i>'}</p></div>
    <div class="card mt"><div class="row between"><h3>Known versions</h3>${isSuper() ? `<button class="btn sm" id="addv">${icon('plus')} Add version manually</button>` : ''}</div>
      ${table([
        { label: 'Version', render: (v) => `<b>${esc(v.version)}</b>${m.latest && m.latest.id === v.id ? ' ' + badge('active', 'Latest') : ''}` },
        { label: 'Released', render: (v) => fmtDateTime(v.released_at) }, { label: 'Size', render: (v) => bytes(v.file_size) },
        { label: 'Source', render: (v) => esc(label(v.source)) }, { label: 'File', render: (v) => `<a href="${esc(v.apk_url)}" target="_blank" rel="noopener">Download</a>` },
        { label: '', render: (v) => (isSuper() ? `<button class="icon-btn" data-dv="${v.id}">${icon('trash')}</button>` : '') },
      ], m.versions, { emptyTitle: 'No versions recorded', emptyText: 'Publish a GitHub Release with the APK attached, then click "Check for updates".' })}</div>
    <div class="card mt"><h3>Installation instructions (shown to workers)</h3>${INSTALL_STEPS}
      <p class="small muted">Workers can open <a href="#/get-app">Get the Android App</a> from the sidebar to download the APK or scan its QR code.</p></div>`;
  apkPanel($('#apk', box), { compact: true });
  $('#check', box).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const r = await API.post('/mobile/check');
    toast(r.is_new ? `Update available: version ${r.latest.version} found on GitHub` : `Up to date — latest is ${r.latest.version}`, 'success', 5000);
    mobile(box);
  }));
  $('#save', box)?.addEventListener('click', (e) => save('mobile', $('#mf', box), e.currentTarget, (d) => ({ github_repo: d.github_repo || '', apk_asset_name: d.apk_asset_name || 'buildforce.apk', apk_download_url: d.apk_download_url || '' })).then(() => mobile(box)));
  $$('[data-dv]', box).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Remove this version from the list? The file on GitHub is not deleted.', { danger: true, ok: 'Remove' }))) return;
    busy(b, async () => { await API.del(`/mobile/versions/${b.dataset.dv}`); mobile(box); });
  }));
  $('#addv', box)?.addEventListener('click', () => {
    const md = modal({
      title: 'Add APK version manually',
      body: `<form id="vf" class="form-grid">${field('Version', '<input name="version" required pattern="\\d+\\.\\d+\\.\\d+" placeholder="1.0.0">', { req: true })}
        ${field('File size (bytes)', '<input type="number" name="file_size" min="0">')}
        ${field('APK URL (https)', '<input name="apk_url" type="url" required placeholder="https://github.com/…/buildforce.apk">', { req: true, full: true })}
        ${field('Release date', '<input type="date" name="released_at">')}
        ${field('Release notes', '<textarea name="release_notes" maxlength="4000"></textarea>', { full: true })}</form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>',
    });
    $('#ok', md.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = $('#vf', md.el); if (!f.reportValidity()) return;
      await API.post('/mobile/versions', formData(f)); md.close(); toast('Version added', 'success'); mobile(box);
    }));
  });
}

// ---------------------------------------------------------------- accounts & security
async function accounts(box) {
  const [rows, emps] = await Promise.all([API.get('/accounts'), API.get('/employees/options')]);
  const me = getCtx().me.user;
  const sec = S.security;
  box.innerHTML = `
    <div class="card"><div class="row between"><div><h3>Login accounts</h3><p class="small muted" style="margin:4px 0 0">${isSuper() ? 'Super Admin / Owner: full access. Admin: workers, attendance, payroll, reports. Worker: own records only.' : 'Admins can manage worker accounts. Administrator accounts are managed by the Super Admin.'}</p></div>
      <button class="btn primary" id="add">${icon('plus')} New account</button></div>
      <div class="filters mt"><select id="rf"><option value="">All roles</option>${isSuper() ? '<option value="super_admin">Super Admin</option><option value="admin">Admin</option>' : ''}<option value="worker">Worker</option></select><input type="search" id="q" placeholder="Search…"></div>
      <div id="al"></div></div>
    <div class="card mt">${roNote()}<h3>Security</h3><form id="sf" class="form-grid">
      ${field('Auto sign-out after inactivity (minutes)', `<input type="number" name="session_timeout_minutes" min="5" max="1440" value="${sec.session_timeout_minutes}" ${ro()}>`)}
      ${field('Minimum password length', `<input type="number" name="min_password_length" min="6" max="32" value="${sec.min_password_length}" ${ro()}>`)}
      ${chk('worker_can_request_leave', sec.worker_can_request_leave, 'Workers can file leave requests from their portal')}
      ${chk('worker_can_download_payslips', sec.worker_can_download_payslips, 'Workers can download their payslips and attendance')}
    </form>${saveBtn('save-sec')}
    <div class="alert info mt"><b>How data is protected:</b> passwords are handled by Supabase Auth; every API request is verified server-side and checked against the user's role; the database uses Row Level Security so workers can only read their own records; the Supabase service-role key exists only on the server (Vercel environment variables), never in this web page.</div></div>`;
  const draw = () => {
    const r = $('#rf', box).value, q = $('#q', box).value.toLowerCase();
    const list = rows.filter((a) => (!r || a.role === r) && (!q || `${a.full_name} ${a.username} ${a.employee_code || ''}`.toLowerCase().includes(q)));
    $('#al', box).innerHTML = table([
      { label: 'Name', render: (a) => `<b>${esc(a.full_name)}</b>${a.id === me.id ? ' <span class="small muted">(you)</span>' : ''}<div class="small muted">@${esc(a.username)}${a.employee_code ? ' • ' + esc(a.employee_code) : ''}</div>` },
      { label: 'Role', render: (a) => badge(a.role) },
      { label: 'Status', render: (a) => badge(a.is_active ? 'active' : 'inactive', a.is_active ? 'Active' : 'Disabled') },
      { label: 'Last sign-in', render: (a) => (a.last_login_at ? fmtDateTime(a.last_login_at) : '<span class="muted">Never</span>'), cls: 'hide-sm' },
      { label: '', render: (a) => (a.id === me.id ? '' : `<div class="btn-group"><button class="btn sm" data-ed="${a.id}">Edit</button><button class="btn sm" data-pw="${a.id}">Reset password</button><button class="icon-btn" data-del="${a.id}" title="Delete">${icon('trash')}</button></div>`) },
    ], list, { emptyTitle: 'No accounts' });
    const find = (id) => rows.find((a) => a.id === id);
    $$('[data-pw]', box).forEach((b) => b.addEventListener('click', () => { const a = find(b.dataset.pw); resetPasswordModal(a.id, a.username); }));
    $$('[data-ed]', box).forEach((b) => b.addEventListener('click', () => editAccount(find(b.dataset.ed), () => accounts(box))));
    $$('[data-del]', box).forEach((b) => b.addEventListener('click', async () => {
      const a = find(b.dataset.del);
      if (!(await confirmDialog(`Delete the login account @${a.username}? ${a.employee_code ? 'The employee record and history are kept.' : ''}`, { danger: true, ok: 'Delete account' }))) return;
      busy(b, async () => { await API.del(`/accounts/${a.id}`); toast('Account deleted', 'success'); accounts(box); });
    }));
  };
  $('#rf', box).addEventListener('change', draw); $('#q', box).addEventListener('input', debounce(draw, 200));
  $('#add', box).addEventListener('click', () => newAccount(emps, rows, () => accounts(box)));
  $('#save-sec', box)?.addEventListener('click', (e) => save('security', $('#sf', box), e.currentTarget));
  draw();
}

function newAccount(emps, existing, onDone) {
  const linked = new Set(existing.filter((a) => a.employee_id).map((a) => a.employee_id));
  const min = S.security.min_password_length;
  const m = modal({
    title: 'New login account',
    body: `<form id="nf" class="form-grid">
      ${field('Role', `<select name="role" id="role">${isSuper() ? '<option value="admin">Admin</option><option value="super_admin">Super Admin / Owner</option>' : ''}<option value="worker">Worker</option></select>`, { req: true })}
      <div class="field" id="empf">${'<label>Employee <span class="req">*</span></label>'}<select name="employee_id">${options(emps.filter((e) => !linked.has(e.id)), null, { blank: '— Select employee —', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` })}</select></div>
      ${field('Full name', '<input name="full_name" required maxlength="120">', { req: true })}
      ${field('Username', '<input name="username" required pattern="[A-Za-z0-9._\\-]{3,40}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">', { req: true, hint: 'Used to sign in (no email needed)' })}
      ${field('Temporary password', `<input name="password" required minlength="${min}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">`, { req: true, hint: `At least ${min} characters` })}
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Create account</button>',
  });
  const f = $('#nf', m.el);
  const sync = () => {
    const w = f.role.value === 'worker';
    $('#empf', m.el).style.display = w ? '' : 'none';
    f.employee_id.required = w;
  };
  f.role.addEventListener('change', sync);
  f.employee_id.addEventListener('change', () => {
    const e = emps.find((x) => String(x.id) === f.employee_id.value);
    if (e) { if (!f.full_name.value) f.full_name.value = `${e.first_name} ${e.last_name}`; if (!f.username.value) f.username.value = `${e.first_name}.${e.last_name}`.toLowerCase().replace(/[^a-z0-9.]/g, ''); }
  });
  sync();
  $('#ok', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!f.reportValidity()) return;
    const d = formData(f); if (d.role !== 'worker') delete d.employee_id;
    await API.post('/accounts', d); m.close(); toast('Account created', 'success'); onDone();
  }));
}

function editAccount(a, onDone) {
  const m = modal({
    title: `Edit account @${a.username}`,
    body: `<form id="ef" class="form-grid">
      ${field('Full name', `<input name="full_name" required maxlength="120" value="${esc(a.full_name)}">`, { req: true })}
      ${field('Username', `<input name="username" required pattern="[A-Za-z0-9._\\-]{3,40}" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(a.username)}">`, { req: true })}
      ${isSuper() ? field('Role', `<select name="role">${options([{ id: 'super_admin', name: 'Super Admin / Owner' }, { id: 'admin', name: 'Admin' }, ...(a.employee_id ? [{ id: 'worker', name: 'Worker' }] : [])], a.role)}</select>`, { hint: 'Changing roles is recorded as a permission change' }) : ''}
      <label class="check field"><input type="checkbox" name="is_active" ${a.is_active ? 'checked' : ''}> Account can sign in</label>
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save</button>',
  });
  $('#ok', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#ef', m.el); if (!f.reportValidity()) return;
    await API.patch(`/accounts/${a.id}`, formData(f)); m.close(); toast('Account updated', 'success'); onDone();
  }));
}

// ---------------------------------------------------------------- backup & restore
function backup(box) {
  const b = S.backup;
  box.innerHTML = `
    <div class="card"><h3>Backup</h3><p class="small muted">Last full backup: <b>${b.last_backup_at ? fmtDateTime(b.last_backup_at) : 'never'}</b>. Keep backup files in a safe place (Google Drive, USB). Supabase also keeps automatic daily backups on paid plans.</p>
      <div class="btn-group mt"><button class="btn primary" id="full">${icon('database')} Download full backup (.json)</button>
        <button class="btn" data-x="employees">${icon('download')} Employees (.xlsx)</button><button class="btn" data-x="attendance">${icon('download')} Attendance (.xlsx)</button><button class="btn" data-x="payroll">${icon('download')} Payroll (.xlsx)</button></div>
      <form id="bf" class="row mt"><div class="field"><label>Remind me to back up every (days)</label><input type="number" name="reminder_days" min="1" max="90" value="${b.reminder_days}" style="width:120px"></div><button class="btn" style="align-self:flex-end">Save</button></form></div>
    <div class="card mt"><h3>Restore</h3>
      <div class="alert error mb"><b>Warning:</b> restoring <b>replaces all company data</b> (employees, attendance, payroll, settings…) with the contents of the backup file. Login accounts in Supabase Auth are kept. Download a fresh backup first. If anything fails, nothing is changed.</div>
      <form id="rf" class="form-grid">
        ${field('Backup file (.json)', '<input type="file" name="file" accept="application/json,.json" required>', { req: true, full: true })}
        ${field('Your password', '<input type="password" name="password" required autocomplete="current-password">', { req: true })}
        ${field('Type RESTORE to confirm', '<input name="confirm" required pattern="RESTORE" autocomplete="off">', { req: true })}
      </form><div class="mt"><button class="btn danger" id="restore">${icon('upload')} Restore database</button></div><div id="rs" class="mt"></div></div>`;
  $('#full', box).addEventListener('click', (e) => busy(e.currentTarget, async () => { await API.download('/backup/export'); S.backup.last_backup_at = new Date().toISOString(); toast('Backup downloaded', 'success'); }));
  $$('[data-x]', box).forEach((btn) => btn.addEventListener('click', () => busy(btn, () => API.download(`/backup/export/${btn.dataset.x}`))));
  $('#bf', box).addEventListener('submit', (e) => { e.preventDefault(); save('backup', e.target, e.submitter); });
  $('#restore', box).addEventListener('click', async (e) => {
    const f = $('#rf', box); if (!f.reportValidity()) return;
    const file = f.file.files[0];
    let data;
    try { data = JSON.parse(await file.text()); } catch { return toast('The file is not valid JSON', 'error'); }
    if (data.app !== 'BuildForce') return toast('This is not a BuildForce backup file', 'error');
    const counts = Object.entries(data.tables || {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${label(k)}: ${v.length}`).join(', ');
    if (!(await confirmDialog(`Restore the backup created ${fmtDateTime(data.created_at)}? (${counts}). All current company data will be replaced.`, { danger: true, ok: 'Yes, restore' }))) return;
    busy(e.currentTarget, async () => {
      const r = await API.post('/backup/restore', { backup: data, password: f.password.value, confirm: f.confirm.value });
      $('#rs', box).innerHTML = `<div class="alert success">Restore complete: ${esc(Object.entries(r.restored).filter(([, n]) => n).map(([k, n]) => `${label(k)} ${n}`).join(', '))}. The page will reload.</div>`;
      toast('Database restored', 'success');
      setTimeout(() => location.reload(), 2500);
    });
  });
}
