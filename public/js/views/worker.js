// WORKER self-service portal: dashboard, profile & ID, attendance, payroll, projects, announcements, leave.
// Workers can only READ their own records (enforced by the API and by Supabase RLS); they can file leave requests.
import * as API from '../api.js';
import { getCtx, changePassword } from '../app.js';
import {
  esc, $, $$, peso, num, fmtDate, fmtDateLong, fmtTime, badge, table, icon, modal, toast, busy, formData, options, field, label, avatar,
  loading, empty, today, addDays, statusOfAttendance, methodLabel, confirmDialog,
} from '../ui.js';
import { announcementCard } from './announcements.js';

const LTYPES = ['sick', 'vacation', 'emergency', 'unpaid'];
const PAGES = { home, 'my-profile': profile, 'my-attendance': attendance, 'my-payroll': payroll, 'my-projects': projects, 'my-announcements': announcements, 'my-leaves': leaves };

export async function render(el, route) {
  if (!getCtx().me.employee) {
    el.innerHTML = empty('No employee record linked', 'Your account is not linked to an employee record. Please contact your administrator.', 'alert');
    return;
  }
  return PAGES[route.name](el, route);
}

const head = (title, sub, actions = '') => `<div class="page-head"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${actions}</div>`;

// ---------------------------------------------------------------- dashboard
async function home(el) {
  const me = getCtx().me;
  const d = await API.get('/me/dashboard');
  const t = d.today;
  const stat = (v, l, ic, color) => `<div class="stat"><div class="ic ${color}">${icon(ic)}</div><div><div class="v">${v}</div><div class="l">${esc(l)}</div></div></div>`;
  el.innerHTML = head(`Hello, ${esc(me.employee.first_name)}!`, `${esc(fmtDateLong(today()))} • ${esc(me.employee.position_name || 'Worker')} • ${esc(me.employee.employee_code)}`, `<a class="btn primary" href="#/my-profile">${icon('qr')} Show my QR / barcode</a>`) + `
    <div class="card today-card mb">
      <h3>Today</h3>
      ${t ? `<div class="row" style="gap:24px;flex-wrap:wrap;margin-top:8px">
          <div><div class="small muted">TIME IN</div><div class="big-time">${fmtTime(t.time_in)}</div></div>
          <div><div class="small muted">TIME OUT</div><div class="big-time">${t.time_out ? fmtTime(t.time_out) : '—'}</div></div>
          <div><div class="small muted">HOURS</div><div class="big-time">${num(t.total_hours)}</div></div>
          <div style="align-self:center">${statusOfAttendance(t)}</div></div>`
        : `<p class="muted">You have not timed in today. Show your QR code or barcode at the site scanner to record TIME IN.</p>`}
    </div>
    <div class="stats">
      ${stat(num(d.month.days), 'Days worked this month', 'calendar', 'green')}
      ${stat(num(d.month.hours), 'Hours this month', 'clock', 'blue')}
      ${stat(num(d.month.ot), 'Approved overtime (hrs)', 'clock', 'purple')}
      ${stat(d.month.late, 'Late arrivals this month', 'alert', 'amber')}
      ${stat(d.last_payslip ? peso(d.last_payslip.net_pay) : '—', d.last_payslip ? `Last net pay (${d.last_payslip.payment_status})` : 'No payslip yet', 'peso', 'orange')}
      ${stat(peso(d.cash_advance_balance), 'Cash advance balance', 'wallet', 'red')}
    </div>
    <div class="grid g2">
      <div class="card"><h3>My project</h3>${d.project ? `<p style="margin:8px 0 0"><b>${esc(d.project.name)}</b><br><span class="muted">${esc(d.project.location)}</span></p>` : '<p class="muted">Not assigned to a project.</p>'}
        ${d.last_payslip ? `<h3 class="mt">Latest payslip</h3><p style="margin:8px 0">${esc(d.last_payslip.payroll_code)} • ${fmtDate(d.last_payslip.period_start)} – ${fmtDate(d.last_payslip.period_end)}<br>Net pay <b>${peso(d.last_payslip.net_pay)}</b> ${badge(d.last_payslip.payment_status)}</p><a class="btn sm" href="#/my-payroll">View payroll</a>` : ''}</div>
      <div class="card"><h3>Announcements</h3><div class="mt-s">${d.announcements.length ? d.announcements.map((a) => announcementCard(a)).join('') : '<p class="muted">No announcements.</p>'}</div></div>
    </div>`;
}

// ---------------------------------------------------------------- profile & ID codes
async function profile(el) {
  const [p, c] = await Promise.all([API.get('/me/profile'), API.get('/me/codes')]);
  const name = [p.first_name, p.middle_name, p.last_name, p.suffix].filter(Boolean).join(' ');
  el.innerHTML = head('My Profile & ID', 'To correct your personal information, please contact your administrator.') + `
    <div class="grid g2">
      <div class="card"><div class="row" style="gap:16px;align-items:center">${avatar(name, p.photo_url, 'xl')}<div><h2 style="margin:0">${esc(name)}</h2><div class="muted">${esc(p.position_name || '—')} • ${esc(p.employee_code)}</div><div class="mt-s">${badge(p.status)}</div></div></div>
        <dl class="kv mt">
          <dt>Employment type</dt><dd>${esc(label(p.employment_type))}</dd><dt>Date hired</dt><dd>${fmtDate(p.date_hired)}</dd>
          <dt>Work schedule</dt><dd>${esc(p.schedule_name)} (${esc(p.schedule_in)}–${esc(p.schedule_out)})</dd>
          <dt>Rate</dt><dd>${p.salary_type === 'hourly' ? `${peso(p.hourly_rate)} per hour` : `${peso(p.daily_wage)} per day`}</dd>
          ${Number(p.allowance_per_day) ? `<dt>Allowance</dt><dd>${peso(p.allowance_per_day)} per day</dd>` : ''}
          <dt>Gender</dt><dd>${esc(label(p.gender) || '—')}</dd><dt>Birthday</dt><dd>${fmtDate(p.birthday)}${p.age != null ? ` (${p.age} yrs)` : ''}</dd>
          <dt>Address</dt><dd>${esc(p.address || '—')}</dd><dt>Contact number</dt><dd>${esc(p.contact_number || '—')}</dd>
          <dt>Emergency contact</dt><dd>${esc(p.emergency_contact_name || '—')}${p.emergency_contact_number ? ` • ${esc(p.emergency_contact_number)}` : ''}</dd>
        </dl>
        <div class="mt"><button class="btn" id="pw">${icon('key')} Change my password</button></div></div>
      <div class="card center"><h3>My attendance code</h3><p class="small muted">Show this at the site scanner to TIME IN / TIME OUT. Do not share screenshots with others.</p>
        <img src="${c.qr}" alt="My QR code" class="my-qr"><div class="mt-s"><img src="${c.barcode}" alt="My barcode" style="max-width:100%;height:70px"></div>
        <div class="small muted mt-s">${esc(c.employee_code)}</div>
        <button class="btn sm mt" id="bright">${icon('eye')} Full screen</button></div>
    </div>`;
  $('#pw', el).addEventListener('click', () => changePassword());
  $('#bright', el).addEventListener('click', () => {
    const m = modal({ title: 'Scan me', body: `<div class="center" style="background:#fff;padding:12px"><img src="${c.qr}" style="width:min(80vw,380px)"><div><img src="${c.barcode}" style="max-width:100%;height:80px"></div><b>${esc(name)}</b></div>` });
    m.el.querySelector('.modal')?.requestFullscreen?.().catch(() => {});
  });
}

// ---------------------------------------------------------------- attendance
async function attendance(el) {
  const perms = getCtx().me.permissions;
  const t = today();
  el.innerHTML = head('My Attendance', 'Your TIME IN / TIME OUT records. If something is wrong, ask your admin to correct it.',
    perms.worker_can_download_payslips ? `<div class="btn-group"><button class="btn" id="pdf">${icon('print')} PDF</button><button class="btn" id="xl">${icon('download')} Excel</button></div>` : '') + `
    <div class="card"><div class="filters"><input type="date" id="f" value="${addDays(t, -30)}"><input type="date" id="to" value="${t}" max="${t}"></div><div id="list">${loading()}</div></div>`;
  const qs = () => `from=${$('#f', el).value}&to=${$('#to', el).value}`;
  const load = async () => {
    const r = await API.get('/me/attendance?' + qs());
    const tot = r.rows.reduce((a, x) => ({ d: a.d + Number(x.day_fraction || 0), h: a.h + Number(x.total_hours || 0), ot: a.ot + (x.overtime_approved ? Number(x.overtime_hours) : 0) }), { d: 0, h: 0, ot: 0 });
    $('#list', el).innerHTML = `<div class="row mb small"><span><b>${num(tot.d)}</b> paid day(s)</span><span><b>${num(tot.h)}</b> hours</span><span><b>${num(tot.ot)}</b> approved OT hours</span></div>` + table([
      { label: 'Date', render: (x) => fmtDate(x.work_date), cls: 'nowrap' }, { label: 'Project', render: (x) => esc(x.project_name || '—'), cls: 'hide-sm' },
      { label: 'Time In', render: (x) => fmtTime(x.time_in) }, { label: 'Time Out', render: (x) => fmtTime(x.time_out) },
      { label: 'Hours', render: (x) => num(x.total_hours), cls: 'num' }, { label: 'Status', render: statusOfAttendance },
      { label: 'Recorded by', render: (x) => esc(methodLabel(x.time_in_method)), cls: 'hide-sm' },
    ], r.rows, { emptyTitle: 'No attendance in this period' });
  };
  $('#f', el).addEventListener('change', load); $('#to', el).addEventListener('change', load);
  $('#pdf', el)?.addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf('/me/attendance/export?format=pdf&' + qs())));
  $('#xl', el)?.addEventListener('click', (e) => busy(e.currentTarget, () => API.download('/me/attendance/export?format=xlsx&' + qs())));
  await load();
}

// ---------------------------------------------------------------- payroll
async function payroll(el) {
  const [r, ca] = await Promise.all([API.get('/me/payroll'), API.get('/me/cash-advances')]);
  el.innerHTML = head('My Payroll', 'Your salary history and payslips. Only approved payrolls are shown.') + `
    <div class="card flush">${table([
      { label: 'Period', render: (x) => `<b>${fmtDate(x.period_start)} – ${fmtDate(x.period_end)}</b><div class="small muted">${esc(x.payroll_code)} • ${esc(label(x.period_type))}</div>` },
      { label: 'Days', render: (x) => num(x.days_worked), cls: 'num' }, { label: 'Gross', render: (x) => peso(x.gross_pay), cls: 'num hide-sm' },
      { label: 'Deductions', render: (x) => peso(x.total_deductions), cls: 'num hide-sm' }, { label: 'Net pay', render: (x) => `<b>${peso(x.net_pay)}</b>`, cls: 'num' },
      { label: 'Status', render: (x) => `${badge(x.payment_status)}${x.payment_date ? `<div class="small muted">${fmtDate(x.payment_date)} • ${esc(label(x.payment_method))}</div>` : ''}` },
      { label: '', render: (x) => `<div class="btn-group"><button class="btn sm" data-v="${x.id}">View</button>${r.can_download ? `<button class="btn sm" data-p="${x.id}">${icon('download')} Payslip</button>` : ''}</div>` },
    ], r.rows, { emptyTitle: 'No payslips yet', emptyText: 'Payslips appear here once your payroll is approved.' })}</div>
    <div class="card mt"><h3>Cash advances &amp; deductions</h3>${table([
      { label: 'Date', render: (x) => fmtDate(x.transaction_date) }, { label: 'Description', render: (x) => `${esc(label(x.type))}<div class="small muted">${esc(x.description)}</div>` },
      { label: 'Amount', render: (x) => peso(x.amount), cls: 'num' }, { label: 'Per payroll', render: (x) => peso(x.deduction_per_payroll), cls: 'num hide-sm' },
      { label: 'Paid', render: (x) => peso(x.amount_paid), cls: 'num' }, { label: 'Balance', render: (x) => `<b>${peso(x.balance)}</b>`, cls: 'num' }, { label: 'Status', render: (x) => badge(x.status) },
    ], ca, { emptyTitle: 'No cash advances' })}</div>`;
  $$('[data-p]', el).forEach((b) => b.addEventListener('click', () => busy(b, () => API.openPdf(`/me/payroll/${b.dataset.p}/payslip.pdf`))));
  $$('[data-v]', el).forEach((b) => b.addEventListener('click', async () => {
    const d = await API.get(`/me/payroll/${b.dataset.v}`);
    const i = d.item;
    const line = (l, v) => (Number(v) ? `<tr><td>${esc(l)}</td><td class="num">${peso(v)}</td></tr>` : '');
    modal({
      title: `Payslip — ${fmtDate(d.payroll.period_start)} to ${fmtDate(d.payroll.period_end)}`,
      body: `<dl class="kv"><dt>Rate</dt><dd>${i.salary_type === 'hourly' ? `${peso(i.hourly_rate)}/hr` : `${peso(i.daily_wage)}/day`}</dd><dt>Days worked</dt><dd>${num(i.days_worked)}</dd>
        <dt>Paid leave</dt><dd>${num(i.paid_leave_days)} day(s)</dd><dt>Absences</dt><dd>${num(i.absent_days)} (not paid)</dd><dt>Approved overtime</dt><dd>${num(i.overtime_hours)} hrs</dd></dl>
        <table class="tbl compact mt"><tbody>${line('Basic pay', i.basic_pay)}${line('Holiday premium', i.holiday_pay)}${line('Overtime pay', i.overtime_pay)}${line('Allowances', i.allowances)}${line('Bonuses', i.bonuses)}${line('Other earnings', i.other_earnings)}
        <tr class="strong"><td>GROSS PAY</td><td class="num">${peso(i.gross_pay)}</td></tr>
        ${line(i.deduction_label || 'Standard deductions', i.standard_deductions)}${line('Late / undertime', i.late_undertime_deduction)}${(i.cash_advance_breakdown || []).map((c) => line(`${label(c.type)}: ${c.description || ''}`.slice(0, 40), c.amount)).join('')}
        ${i.adjustments.filter((a) => a.type === 'deduction').map((a) => line(a.description, a.amount)).join('')}
        <tr class="strong"><td>TOTAL DEDUCTIONS</td><td class="num">${peso(i.total_deductions)}</td></tr><tr class="strong big"><td>NET PAY</td><td class="num">${peso(i.net_pay)}</td></tr></tbody></table>
        <p class="small muted">${i.payment_status === 'paid' ? `Paid ${fmtDate(i.payment_date)} via ${esc(label(i.payment_method))}${i.payment_reference ? ` (ref ${esc(i.payment_reference)})` : ''}` : 'Not yet paid.'}</p>`,
    });
  }));
}

// ---------------------------------------------------------------- projects
async function projects(el) {
  const rows = await API.get('/me/projects');
  el.innerHTML = head('My Projects', 'Construction sites you are or were assigned to.') + (rows.length ? `<div class="grid g2">${rows.map((p) => `
    <div class="card"><div class="row between"><span class="small muted">${esc(p.project_code)}</span>${p.is_active ? badge('active', 'Current assignment') : badge('', 'Past')}</div>
      <h3 style="margin:6px 0 2px">${esc(p.name)}</h3><div class="muted small">${esc(p.location)}${p.client_name ? ` • ${esc(p.client_name)}` : ''}</div>
      <dl class="kv mt-s"><dt>My role</dt><dd>${esc(p.role || '—')}</dd><dt>Assigned</dt><dd>${fmtDate(p.start_date)} – ${p.end_date ? fmtDate(p.end_date) : 'present'}</dd><dt>Project status</dt><dd>${badge(p.status)}</dd><dt>Expected completion</dt><dd>${fmtDate(p.expected_end_date)}</dd></dl>
      ${p.description ? `<p class="small" style="white-space:pre-wrap">${esc(p.description)}</p>` : ''}</div>`).join('')}</div>` : `<div class="card">${empty('No project assignments yet', '', 'building')}</div>`);
}

// ---------------------------------------------------------------- announcements
async function announcements(el) {
  const rows = await API.get('/me/announcements');
  el.innerHTML = head('Announcements', 'Schedules, site assignments, holidays, payroll notices and emergency alerts.') +
    (rows.length ? rows.map((a) => announcementCard(a)).join('') : `<div class="card">${empty('No announcements', '', 'megaphone')}</div>`);
}

// ---------------------------------------------------------------- leave
async function leaves(el) {
  const r = await API.get('/me/leaves');
  el.innerHTML = head('Leave Requests', 'File a leave request; your admin will approve or reject it.', r.can_request ? `<button class="btn primary" id="add">${icon('plus')} Request leave</button>` : '') +
    (r.can_request ? '' : '<div class="alert info mb">Leave requests through the app are disabled. Please talk to your administrator.</div>') + `
    <div class="card">${table([
      { label: 'Type', render: (l) => `${esc(label(l.leave_type))}${l.status === 'approved' ? `<div class="small muted">${l.is_paid ? 'With pay' : 'Without pay'}</div>` : ''}` },
      { label: 'Dates', render: (l) => `${fmtDate(l.start_date)}${l.end_date !== l.start_date ? ' – ' + fmtDate(l.end_date) : ''}<div class="small muted">${Number(l.days)} day(s)</div>` },
      { label: 'Reason', render: (l) => esc(l.reason || '—') },
      { label: 'Status', render: (l) => `${badge(l.status)}${l.admin_remarks ? `<div class="small">“${esc(l.admin_remarks)}”</div>` : ''}` },
      { label: '', render: (l) => (l.status === 'pending' ? `<button class="btn sm" data-c="${l.id}">Cancel</button>` : '') },
    ], r.rows, { emptyTitle: 'No leave requests yet' })}</div>`;
  $$('[data-c]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Cancel this leave request?', { ok: 'Cancel request' }))) return;
    busy(b, async () => { await API.post(`/me/leaves/${b.dataset.c}/cancel`); toast('Request cancelled', 'success'); leaves(el); });
  }));
  $('#add', el)?.addEventListener('click', () => {
    const m = modal({
      title: 'Request leave',
      body: `<form id="lf" class="form-grid">${field('Leave type', `<select name="leave_type">${options(LTYPES)}</select>`, { req: true, full: true })}
        ${field('Start date', `<input type="date" name="start_date" required value="${today()}">`, { req: true })}${field('End date', `<input type="date" name="end_date" required value="${today()}">`, { req: true })}
        ${field('Reason', '<textarea name="reason" required maxlength="500"></textarea>', { req: true, full: true })}</form>
        <p class="small muted">Whether the leave is paid is decided by your administrator when approving.</p>`,
      foot: '<button class="btn" data-close>Close</button><button class="btn primary" id="ok">Submit request</button>',
    });
    $('#ok', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = $('#lf', m.el); if (!f.reportValidity()) return;
      const d = formData(f); if (d.end_date < d.start_date) return toast('End date must be on or after the start date', 'error');
      await API.post('/me/leaves', d); m.close(); toast('Leave request submitted', 'success'); leaves(el);
    }));
  });
}
