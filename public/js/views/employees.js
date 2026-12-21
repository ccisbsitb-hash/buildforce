import * as API from '../api.js';
import { getCtx, setQuery, navigate } from '../app.js';
import {
  esc, $, $$, peso, num, fmtDate, fmtTime, fmtDateTime, badge, person, avatar, table, icon, modal, confirmDialog, askReason, toast, busy,
  formData, options, field, resizeImage, label, debounce, statusOfAttendance, loading, today,
} from '../ui.js';

const TYPES = ['regular', 'project_based', 'contractual', 'temporary'];
const STATUSES = ['active', 'inactive', 'on_leave', 'resigned', 'terminated'];
let lookups = null;

async function loadLookups(force) {
  if (lookups && !force) return lookups;
  const [positions, projects, schedules, settings] = await Promise.all([API.get('/positions'), API.get('/projects/options'), API.get('/schedules'), API.get('/settings')]);
  lookups = { positions, projects, schedules, settings };
  return lookups;
}

export async function render(el, route) {
  await loadLookups(true);
  if (route.id) return renderProfile(el, Number(route.id));
  const q = route.query;
  el.innerHTML = `
    <div class="page-head"><div><h1>Employees</h1><p>Register workers, manage wages, QR codes, barcodes and login accounts.</p></div>
      <div class="btn-group">
        <button class="btn primary" id="add">${icon('plus')} Add employee</button>
        <button class="btn" id="ids">${icon('card')} Print ID cards</button>
        <button class="btn" id="xlsx">${icon('download')} Excel</button>
        <button class="btn" id="pdf">${icon('download')} PDF</button>
        <button class="btn" id="positions">${icon('hardhat')} Job positions</button>
      </div></div>
    <div class="card">
      <form class="filters" id="filters" onsubmit="return false">
        <input type="search" name="search" placeholder="Search name, ID or contact…" value="${esc(q.search || '')}">
        <select name="status">${options(STATUSES, q.status, { blank: 'All statuses' })}</select>
        <select name="position_id">${options(lookups.positions, q.position_id, { blank: 'All positions' })}</select>
        <select name="project_id">${options(lookups.projects, q.project_id, { blank: 'All projects' })}</select>
        <select name="employment_type">${options(TYPES, q.employment_type, { blank: 'All types' })}</select>
        <label class="check"><input type="checkbox" name="archived" ${q.archived === 'true' ? 'checked' : ''}> Show archived</label>
      </form>
      <div id="list">${loading()}</div>
    </div>`;
  const form = $('#filters', el);
  const load = async () => {
    const f = formData(form);
    const qs = new URLSearchParams(Object.entries({ ...f, archived: f.archived ? 'true' : '' }).filter(([, v]) => v)).toString();
    setQuery(Object.fromEntries(new URLSearchParams(qs)));
    const rows = await API.get('/employees?' + qs);
    $('#list', el).innerHTML = `<div class="row between mb small muted"><span>${rows.length} employee(s)</span><label class="check"><input type="checkbox" id="all"> Select all for ID cards</label></div>` + table([
      { label: '', render: (r) => `<input type="checkbox" class="sel" value="${r.id}" onclick="event.stopPropagation()">` },
      { label: 'Employee', render: (r) => person(r.full_name, r.photo_url, r.employee_code) },
      { label: 'Position', render: (r) => esc(r.position_name || '—') },
      { label: 'Project', render: (r) => esc(r.project_name || '—'), cls: 'hide-sm' },
      { label: 'Type', render: (r) => esc(label(r.employment_type)), cls: 'hide-sm' },
      { label: 'Wage', render: (r) => (r.salary_type === 'hourly' ? `${peso(r.hourly_rate)}/hr` : `${peso(r.daily_wage)}/day`), cls: 'num' },
      { label: 'Status', render: (r) => (r.archived_at ? badge('', 'Archived') : badge(r.status)) },
      { label: 'Login', render: (r) => (r.account_username ? `<span class="small">@${esc(r.account_username)}</span>` : '<span class="small muted">none</span>'), cls: 'hide-sm' },
    ], rows, { emptyTitle: 'No employees found', emptyText: 'Try other filters or add a new employee.', rowAttr: (r) => `class="clickable" data-id="${r.id}"` });
    $$('tr[data-id]', el).forEach((tr) => tr.addEventListener('click', () => navigate(`#/employees/${tr.dataset.id}`)));
    const all = $('#all', el);
    if (all) all.addEventListener('change', () => $$('.sel', el).forEach((c) => { c.checked = all.checked; }));
  };
  form.addEventListener('input', debounce(load, 300));
  form.addEventListener('change', load);
  $('#add', el).addEventListener('click', () => employeeForm(null, (e) => navigate(`#/employees/${e.id}`)));
  $('#xlsx', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/employees/export?format=xlsx&status=${form.status.value}&archived=${form.archived.checked}`)));
  $('#pdf', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/employees/export?format=pdf&status=${form.status.value}&archived=${form.archived.checked}`)));
  $('#ids', el).addEventListener('click', (e) => {
    const ids = $$('.sel:checked', el).map((c) => Number(c.value));
    if (!ids.length) return toast('Tick the employees whose ID cards you want to print', 'warn');
    busy(e.currentTarget, () => API.openPdf('/employees/id-cards', { method: 'POST', body: { employee_ids: ids } }));
  });
  $('#positions', el).addEventListener('click', positionsModal);
  await load();
}

// ------------------------------------------------------------------ form
export function employeeForm(e, onSaved) {
  const s = lookups.settings.payroll;
  const isNew = !e;
  e = e || { employment_type: 'project_based', status: 'active', salary_type: 'daily', daily_wage: s.default_daily_wage, allowance_per_day: s.default_allowance_per_day, deduction_per_payroll: s.default_deduction_per_payroll, deduction_label: s.default_deduction_label, date_hired: today() };
  let photo = null;
  const m = modal({
    title: isNew ? 'Register new employee' : `Edit ${e.full_name}`, size: 'wide',
    body: `<form id="emp-form" class="form-grid" autocomplete="off">
      <div class="form-section">Personal information</div>
      <div class="field full"><div class="photo-pick">${avatar(e.full_name || '?', e.photo_url, 'lg')}<div><label class="btn sm">${icon('camera')} ${e.photo_url ? 'Change' : 'Add'} profile picture<input type="file" accept="image/*" capture="user" id="photo" hidden></label><div class="hint small muted mt-s">JPG/PNG, resized automatically. Stored in Supabase Storage.</div></div></div></div>
      ${field('First name', `<input name="first_name" required maxlength="60" value="${esc(e.first_name || '')}">`, { req: true })}
      ${field('Middle name', `<input name="middle_name" maxlength="60" value="${esc(e.middle_name || '')}">`)}
      ${field('Last name', `<input name="last_name" required maxlength="60" value="${esc(e.last_name || '')}">`, { req: true })}
      ${field('Suffix', `<input name="suffix" maxlength="10" placeholder="Jr., Sr., III" value="${esc(e.suffix || '')}">`)}
      ${field('Gender', `<select name="gender">${options(['male', 'female', 'other'], e.gender, { blank: '—' })}</select>`)}
      ${field('Birthday', `<input type="date" name="birthday" value="${esc(e.birthday || '')}" max="${today()}">`, { hint: 'Age is computed automatically' })}
      ${field('Complete address', `<input name="address" maxlength="255" value="${esc(e.address || '')}">`, { full: true })}
      ${field('Contact number', `<input name="contact_number" inputmode="tel" maxlength="30" placeholder="09XX XXX XXXX" value="${esc(e.contact_number || '')}">`)}
      ${field('Emergency contact person', `<input name="emergency_contact_name" maxlength="120" value="${esc(e.emergency_contact_name || '')}">`)}
      ${field('Emergency contact number', `<input name="emergency_contact_number" inputmode="tel" maxlength="30" value="${esc(e.emergency_contact_number || '')}">`)}
      <div class="form-section">Employment</div>
      ${field('Position / job title', `<select name="position_id">${options(lookups.positions.filter((p) => p.is_active || p.id === e.position_id), e.position_id, { blank: '— Select —' })}</select>`)}
      ${field('Employment type', `<select name="employment_type" required>${options(TYPES, e.employment_type)}</select>`, { req: true })}
      ${field('Date hired', `<input type="date" name="date_hired" value="${esc(e.date_hired || '')}">`)}
      ${field('Employment status', `<select name="status" required>${options(STATUSES, e.status)}</select>`, { req: true })}
      ${field('Work schedule', `<select name="schedule_id">${options(lookups.schedules.filter((x) => x.is_active), e.schedule_id, { blank: `Company default (${lookups.settings.attendance.time_in}–${lookups.settings.attendance.time_out})`, text: (x) => x.name })}</select>`)}
      ${isNew ? field('Assign to project', `<select name="project_id">${options(lookups.projects, null, { blank: '— Not assigned —', text: (p) => `${p.project_code} – ${p.name}` })}</select>`) : '<div></div>'}
      <div class="form-section">Wage (individual per worker)</div>
      ${field('Salary type', `<select name="salary_type" id="stype">${options(['daily', 'hourly'], e.salary_type, { text: (x) => x })}</select>`, { req: true })}
      ${field('Daily wage (₱)', `<input type="number" step="0.01" min="0" name="daily_wage" value="${esc(e.daily_wage ?? '')}">`, { hint: 'Paid per day worked (half day = 50%)' })}
      ${field('Hourly rate (₱)', `<input type="number" step="0.01" min="0" name="hourly_rate" value="${esc(e.hourly_rate || '')}">`, { hint: 'Required for hourly workers; optional otherwise' })}
      ${field('Overtime multiplier', `<input type="number" step="0.05" min="1" max="5" name="overtime_multiplier" placeholder="Company default ${s.default_overtime_multiplier}" value="${esc(e.overtime_multiplier || '')}">`, { hint: 'Leave blank to use the company default' })}
      ${field('Allowance per day worked (₱)', `<input type="number" step="0.01" min="0" name="allowance_per_day" value="${esc(e.allowance_per_day ?? 0)}">`)}
      ${field('Fixed allowance per payroll (₱)', `<input type="number" step="0.01" min="0" name="allowance_per_payroll" value="${esc(e.allowance_per_payroll ?? 0)}">`)}
      ${field('Standard deduction per payroll (₱)', `<input type="number" step="0.01" min="0" name="deduction_per_payroll" value="${esc(e.deduction_per_payroll ?? 0)}">`)}
      ${field('Deduction label', `<input name="deduction_label" maxlength="80" placeholder="e.g. SSS / PhilHealth / Pag-IBIG" value="${esc(e.deduction_label || '')}">`)}
      ${field('Notes', `<textarea name="notes" maxlength="2000">${esc(e.notes || '')}</textarea>`, { full: true })}
      ${isNew ? `<div class="form-section">Worker login (optional)</div>
      ${field('Username', '<input name="account_username" maxlength="40" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="e.g. juan.delacruz">', { hint: 'Lets the worker view attendance and payslips' })}
      ${field('Temporary password', `<input name="account_password" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" minlength="${getCtx().me.min_password_length}" placeholder="At least ${getCtx().me.min_password_length} characters">`)}` : ''}
    </form>`,
    foot: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">${isNew ? 'Register employee' : 'Save changes'}</button>`,
  });
  $('#photo', m.el).addEventListener('change', async (ev) => {
    try {
      photo = await resizeImage(ev.target.files[0]);
      const holder = $('.photo-pick .avatar', m.el);
      holder.outerHTML = `<img class="avatar lg" src="${photo}" alt="">`;
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#save', m.el).addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
    const form = $('#emp-form', m.el);
    if (!form.reportValidity()) return;
    const d = formData(form);
    if (d.account_username && !d.account_password) throw new Error('Enter a temporary password for the login account');
    let saved;
    if (isNew) {
      saved = await API.post('/employees', { ...d, photo });
      toast(`${saved.full_name} registered as ${saved.employee_code}. QR code and barcode were generated.`, 'success', 5000);
      (saved.warnings || []).forEach((w) => toast(w, 'warn', 7000));
      if (saved.account_username && d.account_password) showCredentials(saved.account_username, d.account_password.trim());
    } else {
      saved = await API.patch(`/employees/${e.id}`, d);
      if (photo) saved = await API.post(`/employees/${e.id}/photo`, { photo });
      toast('Employee information saved', 'success');
    }
    m.close();
    onSaved && onSaved(saved);
  }));
}

function positionsModal() {
  const m = modal({ title: 'Job positions', body: loading() });
  const load = async () => {
    const rows = await API.get('/positions');
    lookups.positions = rows;
    m.body.innerHTML = `<form class="row mb" id="pos-form"><input name="name" placeholder="New position, e.g. Tile Setter" maxlength="80" class="grow" required><button class="btn primary">${icon('plus')} Add</button></form>` +
      table([
        { label: 'Position', render: (r) => esc(r.name) }, { label: 'Employees', render: (r) => r.employees, cls: 'num' },
        { label: 'Active', render: (r) => `<input type="checkbox" data-pid="${r.id}" ${r.is_active ? 'checked' : ''}>` },
      ], rows);
    $('#pos-form', m.el).addEventListener('submit', (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { await API.post('/positions', formData(ev.target)); toast('Position added', 'success'); load(); }); });
    $$('[data-pid]', m.el).forEach((c) => c.addEventListener('change', () => API.patch(`/positions/${c.dataset.pid}`, { is_active: c.checked }).then(() => toast('Saved', 'success')).catch((er) => toast(er.message, 'error'))));
  };
  load();
}

// ------------------------------------------------------------------ profile
async function renderProfile(el, id) {
  const e = await API.get(`/employees/${id}`);
  const ctx = getCtx();
  el.innerHTML = `
    <div class="page-head no-print"><div><a href="#/employees" class="small">← Back to employees</a><h1>${esc(e.full_name)}</h1><p>${esc(e.employee_code)} • ${esc(e.position_name || 'No position')} ${e.archived_at ? badge('', 'Archived') : badge(e.status)}</p></div>
      <div class="btn-group">
        <button class="btn primary" id="edit">${icon('edit')} Edit</button>
        <button class="btn" id="print">${icon('print')} Print profile</button>
        <button class="btn" id="idcard">${icon('card')} ID card</button>
        ${e.archived_at ? `<button class="btn" id="restore">${icon('refresh')} Restore</button>` : `<button class="btn danger" id="archive">${icon('archive')} Archive</button>`}
      </div></div>
    <div class="grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
      <div class="card">
        <div class="profile-head mb">${avatar(e.full_name, e.photo_url, 'xl')}
          <div><h2>${esc(e.full_name)}</h2><div class="muted">${esc(e.position_name || '—')} • ${esc(label(e.employment_type))}</div>
          <div class="mt-s">${e.project_name ? badge('ongoing', e.project_name) : badge('', 'No project')} ${e.account_username ? badge('worker', '@' + e.account_username) : ''}</div></div></div>
        <div class="tabs" id="tabs"><button data-t="info" class="active">Information</button><button data-t="att">Attendance</button><button data-t="proj">Projects</button><button data-t="acct">Login account</button><button data-t="hist">History</button></div>
        <div id="tab"></div>
      </div>
      <div>
        <div class="card"><h3>QR code & barcode</h3>
          <div class="codes-box"><img id="qr-img" width="170" height="170" alt="QR code"><img id="bar-img" style="max-width:100%;height:80px" alt="Barcode"></div>
          <p class="small muted center">Code: <span class="mono">${esc(e.scan_code)}</span><br>Contains only a random ID — no personal data.</p>
          <div class="btn-group" style="justify-content:center">
            <button class="btn sm" id="dl-qr">${icon('download')} QR PNG</button><button class="btn sm" id="dl-bar">${icon('download')} Barcode PNG</button>
            <button class="btn sm danger" id="regen">${icon('refresh')} Regenerate</button></div>
        </div>
        <div class="card mt"><h3>This month</h3><dl class="kv">
          <dt>Paid days</dt><dd>${num(e.month_stats.days)}</dd><dt>Hours worked</dt><dd>${num(e.month_stats.hours)}</dd>
          <dt>Late arrivals</dt><dd>${e.month_stats.late}</dd><dt>Cash advance balance</dt><dd>${peso(e.cash_advance_balance)}</dd></dl>
          <div class="btn-group mt"><a class="btn sm" href="#/attendance?employee_id=${e.id}&from=${today().slice(0, 8)}01&to=${today()}">Attendance</a><a class="btn sm" href="#/cash-advances?employee_id=${e.id}">Cash advances</a></div>
        </div>
      </div>
    </div>`;
  API.imageUrl(`/employees/${id}/qr.png`).then((u) => { $('#qr-img', el).src = u; }).catch(() => {});
  API.imageUrl(`/employees/${id}/barcode.png`).then((u) => { $('#bar-img', el).src = u; }).catch(() => {});
  $('#edit', el).addEventListener('click', () => employeeForm(e, () => renderProfile(el, id)));
  $('#print', el).addEventListener('click', (ev) => busy(ev.currentTarget, () => API.openPdf(`/employees/${id}/profile.pdf`)));
  $('#idcard', el).addEventListener('click', (ev) => busy(ev.currentTarget, () => API.openPdf('/employees/id-cards', { method: 'POST', body: { employee_ids: [id] } })));
  $('#dl-qr', el).addEventListener('click', (ev) => busy(ev.currentTarget, () => API.download(`/employees/${id}/qr.png?download=1`)));
  $('#dl-bar', el).addEventListener('click', (ev) => busy(ev.currentTarget, () => API.download(`/employees/${id}/barcode.png?download=1`)));
  $('#regen', el).addEventListener('click', async () => {
    const reason = await askReason('A new QR code and barcode will be created. The old ID card will STOP working immediately.', { title: 'Regenerate codes', ok: 'Regenerate', danger: true, placeholder: 'e.g. ID card lost' });
    if (!reason) return;
    await busy(null, async () => { await API.post(`/employees/${id}/regenerate-code`, { reason }); toast('New codes generated. Print a new ID card.', 'success'); renderProfile(el, id); });
  });
  const arch = $('#archive', el);
  if (arch) arch.addEventListener('click', async () => {
    if (!(await confirmDialog(`Archive ${e.full_name}? The worker will be hidden from lists, removed from projects and their login will be disabled. Records are kept.`, { ok: 'Archive', danger: true }))) return;
    await busy(arch, async () => { await API.post(`/employees/${id}/archive`); toast('Employee archived', 'success'); renderProfile(el, id); });
  });
  const rest = $('#restore', el);
  if (rest) rest.addEventListener('click', () => busy(rest, async () => { await API.post(`/employees/${id}/restore`); toast('Employee restored', 'success'); renderProfile(el, id); }));

  const tabs = {
    info: () => `<dl class="kv">
      <dt>Employee ID</dt><dd>${esc(e.employee_code)}</dd><dt>Full name</dt><dd>${esc(e.full_name)}</dd>
      <dt>Gender</dt><dd>${esc(label(e.gender) || '—')}</dd><dt>Birthday</dt><dd>${fmtDate(e.birthday)}</dd><dt>Age</dt><dd>${e.age ?? '—'}</dd>
      <dt>Address</dt><dd>${esc(e.address || '—')}</dd><dt>Contact number</dt><dd>${esc(e.contact_number || '—')}</dd>
      <dt>Emergency contact</dt><dd>${esc(e.emergency_contact_name || '—')} ${e.emergency_contact_number ? '• ' + esc(e.emergency_contact_number) : ''}</dd>
      <dt>Position</dt><dd>${esc(e.position_name || '—')}</dd><dt>Employment type</dt><dd>${esc(label(e.employment_type))}</dd>
      <dt>Date hired</dt><dd>${fmtDate(e.date_hired)}</dd><dt>Status</dt><dd>${badge(e.status)}</dd>
      <dt>Work schedule</dt><dd>${esc(e.schedule_name || 'Company default')}</dd>
      <dt>Salary type</dt><dd>${esc(label(e.salary_type))}</dd><dt>Daily wage</dt><dd>${peso(e.daily_wage)}</dd><dt>Hourly rate</dt><dd>${e.hourly_rate ? peso(e.hourly_rate) : '—'}</dd>
      <dt>Overtime multiplier</dt><dd>${e.overtime_multiplier || 'Company default'}</dd>
      <dt>Allowances</dt><dd>${peso(e.allowance_per_day)}/day + ${peso(e.allowance_per_payroll)}/payroll</dd>
      <dt>Standard deduction</dt><dd>${peso(e.deduction_per_payroll)} ${e.deduction_label ? '(' + esc(e.deduction_label) + ')' : ''}</dd>
      <dt>Notes</dt><dd style="white-space:pre-wrap">${esc(e.notes || '—')}</dd></dl>`,
    att: async () => {
      const r = await API.get(`/attendance?employee_id=${id}&from=${new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)}&to=${today()}`);
      return table([
        { label: 'Date', render: (x) => fmtDate(x.work_date), cls: 'nowrap' }, { label: 'In', render: (x) => fmtTime(x.time_in) }, { label: 'Out', render: (x) => fmtTime(x.time_out) },
        { label: 'Hours', render: (x) => num(x.total_hours), cls: 'num' }, { label: 'Project', render: (x) => esc(x.project_name || '—'), cls: 'hide-sm' }, { label: 'Status', render: statusOfAttendance },
      ], r.rows, { emptyTitle: 'No attendance in the last 30 days' });
    },
    proj: () => table([
      { label: 'Project', render: (a) => `<b>${esc(a.project_name)}</b><div class="small muted">${esc(a.project_code)}</div>` },
      { label: 'From', render: (a) => fmtDate(a.start_date) }, { label: 'To', render: (a) => (a.end_date ? fmtDate(a.end_date) : '—') },
      { label: 'Status', render: (a) => (a.is_active ? badge('active', 'Current') : badge('', 'Ended')) },
    ], e.assignments, { emptyTitle: 'Not assigned to any project yet', emptyText: 'Assign workers from the Projects page.' }),
    acct: () => (e.account_username
      ? `<p>Login username: <b>@${esc(e.account_username)}</b> ${e.account_active ? badge('active') : badge('inactive', 'Disabled')}</p>
         <div class="btn-group"><button class="btn" id="reset-pw">${icon('key')} Reset password</button><button class="btn" id="toggle-acct">${e.account_active ? 'Disable login' : 'Enable login'}</button></div>`
      : `<p class="muted">This worker has no login yet. With a login they can view their attendance, payslips, projects and announcements.</p>
         <form id="acct-form" class="form-grid">${field('Username', `<input name="username" required maxlength="40" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" value="${esc(e.employee_code.toLowerCase())}">`, { req: true })}
         ${field('Temporary password', `<input name="password" required minlength="${ctx.me.min_password_length}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off">`, { req: true })}
         <div class="field full"><button class="btn primary" style="width:max-content">${icon('key')} Create login</button></div></form>`),
    hist: async () => {
      const rows = await API.get(`/employees/${id}/history`);
      return table([{ label: 'When', render: (r) => fmtDateTime(r.created_at), cls: 'nowrap' }, { label: 'By', render: (r) => esc(r.user_name) }, { label: 'Change', render: (r) => esc(r.description) }], rows, { emptyTitle: 'No changes recorded' });
    },
  };
  const show = async (t) => {
    $$('#tabs button', el).forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    const box = $('#tab', el);
    box.innerHTML = loading();
    box.innerHTML = await tabs[t]();
    if (t === 'acct') bindAccount();
  };
  const bindAccount = () => {
    const f = $('#acct-form', el);
    if (f) f.addEventListener('submit', (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { const d = formData(f); const r = await API.post(`/employees/${id}/account`, d); renderProfile(el, id); showCredentials(r.username || d.username.trim().toLowerCase(), d.password.trim()); }); });
    const rp = $('#reset-pw', el);
    if (rp) rp.addEventListener('click', () => resetPasswordModal(e.account_id, e.account_username));
    const tg = $('#toggle-acct', el);
    if (tg) tg.addEventListener('click', () => busy(tg, async () => { await API.patch(`/accounts/${e.account_id}`, { is_active: !e.account_active }); toast('Account updated', 'success'); renderProfile(el, id); }));
  };
  $$('#tabs button', el).forEach((b) => b.addEventListener('click', () => show(b.dataset.t)));
  show('info');
}

/** Show the exact sign-in details to hand to the worker (avoids typos when copying them). */
export function showCredentials(username, password, title = 'Login account ready') {
  const site = location.origin;
  const m = modal({
    title,
    body: `<p class="muted" style="margin-top:0">Give these to the worker. They sign in at <b>${esc(site)}</b> or in the BuildForce Android app.</p>
      <div class="cred-box"><div><span class="muted small">Username</span><b>${esc(username)}</b></div><div><span class="muted small">Password</span><b>${esc(password)}</b></div></div>
      <p class="small muted">The password is case-sensitive. The username is typed without the “@”. The worker can change the password in My Profile.</p>`,
    foot: '<button class="btn" id="copy">Copy</button><button class="btn primary" data-close>Done</button>',
  });
  $('#copy', m.el).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`Website: ${site}\nUsername: ${username}\nPassword: ${password}`); toast('Copied', 'success'); } catch { toast('Copy not available — write it down', 'warn'); }
  });
}

export function resetPasswordModal(accountId, username) {
  const min = getCtx().me.min_password_length;
  const m = modal({
    title: `Reset password — @${username}`,
    body: `<form id="rp" class="form-grid" style="grid-template-columns:1fr">${field('New password', `<input name="password" required minlength="${min}" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off">`, { req: true, hint: `At least ${min} characters. Tell the user to change it after signing in.` })}</form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Reset password</button>',
  });
  $('#go', m.el).addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
    const f = $('#rp', m.el); if (!f.reportValidity()) return;
    const d = formData(f);
    await API.post(`/accounts/${accountId}/reset-password`, d); m.close(); showCredentials(username, d.password.trim(), 'Password reset');
  }));
}
