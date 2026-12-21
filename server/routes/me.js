'use strict';
/** Current user: profile, password, and the WORKER self-service portal (read-only data + leave requests). */
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate, idParam } = require('../lib/validate');
const { bad, forbidden, notFound } = require('../lib/errors');
const { admin, usernameToEmail, withPhotoUrls } = require('../lib/supabase');
const { sendFile } = require('../lib/http');
const codes = require('../services/codes');
const pdf = require('../services/pdf');
const excel = require('../services/excel');
const reports = require('../services/reports');
const { displayStatus } = require('../services/attendance');
const { payslipData } = require('./payroll');

router.get('/', async (req, res) => {
  const all = await settingsLib.getAll();
  let employee = null;
  if (req.user.employee_id) {
    employee = await db.one(
      `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.photo_path, p.name AS position_name FROM employees e
         LEFT JOIN positions p ON p.id = e.position_id WHERE e.id = $1`, [req.user.employee_id]);
    if (employee) await withPhotoUrls([employee]);
  }
  res.json({
    user: req.user, employee,
    company: all.company,
    permissions: {
      worker_can_request_leave: all.security.worker_can_request_leave,
      worker_can_download_payslips: all.security.worker_can_download_payslips,
    },
    session_timeout_minutes: all.security.session_timeout_minutes,
    min_password_length: all.security.min_password_length,
    scanner_mode: all.attendance.scanner_mode,
    backup_reminder: req.user.role === 'super_admin' ? backupReminder(all.backup) : null,
  });
});

function backupReminder(b) {
  const days = b.last_backup_at ? Math.floor((Date.now() - new Date(b.last_backup_at)) / 86400000) : null;
  if (days === null || days >= b.reminder_days) return { last_backup_at: b.last_backup_at, days_since: days, reminder_days: b.reminder_days };
  return null;
}

// Called by the browser right after a successful Supabase sign-in
router.post('/login-event', async (req, res) => {
  await db.query('UPDATE profiles SET last_login_at = NOW() WHERE id = $1', [req.user.id]);
  await audit.log(req, 'auth.login', 'profile', req.user.id, `${req.user.full_name} signed in (${req.user.role.replace('_', ' ')})`);
  res.json({ ok: true });
});

router.post('/password', async (req, res) => {
  const sec = await settingsLib.get('security');
  const d = validate(req.body, {
    current_password: { type: 'string', required: true },
    new_password: { type: 'string', required: true, min: sec.min_password_length, max: 72 },
  });
  if (d.current_password === d.new_password) throw bad('The new password must be different');
  // verify current password with Supabase Auth
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: process.env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: usernameToEmail(req.user.username), password: d.current_password }),
  });
  if (!r.ok) throw bad('Current password is incorrect');
  const { error } = await admin().auth.admin.updateUserById(req.user.id, { password: d.new_password });
  if (error) throw bad(error.message);
  await audit.log(req, 'auth.password_change', 'profile', req.user.id, `${req.user.full_name} changed their password`);
  res.json({ ok: true });
});

// ----------------------------------------------------------------- worker portal
function needEmployee(req) {
  if (!req.user.employee_id) throw notFound('Employee record for this account');
  return req.user.employee_id;
}

router.get('/profile', async (req, res) => {
  const id = needEmployee(req);
  const e = await db.one(
    `SELECT e.id, e.employee_code, e.first_name, e.middle_name, e.last_name, e.suffix, e.photo_path, e.gender, e.birthday, e.address,
            e.contact_number, e.emergency_contact_name, e.emergency_contact_number, e.employment_type, e.date_hired, e.status,
            e.salary_type, e.daily_wage, e.hourly_rate, e.allowance_per_day, e.allowance_per_payroll, e.deduction_per_payroll, e.deduction_label,
            p.name AS position_name, ws.name AS schedule_name, ws.time_in AS schedule_in, ws.time_out AS schedule_out
       FROM employees e LEFT JOIN positions p ON p.id = e.position_id LEFT JOIN work_schedules ws ON ws.id = e.schedule_id WHERE e.id = $1`, [id]);
  if (!e) throw notFound('Employee');
  await withPhotoUrls([e]);
  e.age = T.age(e.birthday);
  if (!e.schedule_name) { const a = await settingsLib.get('attendance'); e.schedule_name = 'Company default'; e.schedule_in = a.time_in; e.schedule_out = a.time_out; }
  res.json(e);
});

router.get('/codes', async (req, res) => {
  const id = needEmployee(req);
  const e = await db.one('SELECT employee_code, scan_code FROM employees WHERE id = $1', [id]);
  const bar = await codes.barcodePng(e.scan_code);
  res.json({ employee_code: e.employee_code, scan_code: e.scan_code, qr: await codes.qrDataUrl(e.scan_code, 420), barcode: 'data:image/png;base64,' + bar.toString('base64') });
});

router.get('/dashboard', async (req, res) => {
  const id = needEmployee(req);
  const today = T.today();
  const monthStart = today.slice(0, 8) + '01';
  const todayRec = await db.one('SELECT * FROM attendance WHERE employee_id = $1 AND work_date = $2', [id, today]);
  const month = await db.one(
    `SELECT COALESCE(SUM(day_fraction),0) AS days, COALESCE(SUM(total_hours),0) AS hours, COALESCE(SUM(overtime_hours) FILTER (WHERE overtime_approved),0) AS ot,
            COUNT(*) FILTER (WHERE late_minutes > 0)::int AS late FROM attendance WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3`, [id, monthStart, today]);
  const lastPay = await db.one(
    `SELECT i.id, i.net_pay, i.gross_pay, i.payment_status, i.payment_date, p.payroll_code, p.period_start, p.period_end FROM payroll_items i
       JOIN payroll p ON p.id = i.payroll_id WHERE i.employee_id = $1 AND p.status <> 'draft' ORDER BY p.period_end DESC LIMIT 1`, [id]);
  const project = await db.one(
    `SELECT pr.name, pr.location, pr.project_code FROM project_assignments a JOIN projects pr ON pr.id = a.project_id WHERE a.employee_id = $1 AND a.is_active`, [id]);
  const balance = await db.one(`SELECT COALESCE(SUM(amount - amount_paid),0) AS balance FROM cash_advances WHERE employee_id = $1 AND status IN ('unpaid','partially_paid')`, [id]);
  const ann = await announcementsFor(id, 5);
  res.json({
    today: todayRec ? { ...todayRec, display_status: displayStatus(todayRec, today) } : null,
    month, last_payslip: lastPay, project, cash_advance_balance: balance.balance, announcements: ann,
  });
});

router.get('/attendance', async (req, res) => {
  const id = needEmployee(req);
  const d = validate(req.query, { from: { type: 'date' }, to: { type: 'date' } });
  const to = d.to || T.today();
  const from = d.from || T.addDays(to, -30);
  const rows = await db.many(
    `SELECT a.*, pr.name AS project_name FROM attendance a LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE a.employee_id = $1 AND a.work_date BETWEEN $2 AND $3 ORDER BY a.work_date DESC`, [id, from, to]);
  const today = T.today();
  res.json({ from, to, rows: rows.map((r) => ({ ...r, display_status: displayStatus(r, today) })) });
});

router.get('/attendance/export', async (req, res) => {
  const id = needEmployee(req);
  const d = validate(req.query, { from: { type: 'date' }, to: { type: 'date' }, format: { type: 'enum', values: ['pdf', 'xlsx'], default: 'pdf' } });
  const to = d.to || T.today();
  const report = await reports.run('employee_attendance', { employee_id: id, from: d.from || T.addDays(to, -30), to });
  const company = await settingsLib.get('company');
  if (d.format === 'xlsx') return sendFile(res, await excel.workbook([{ name: 'Attendance', ...report }], company.name), 'my-attendance.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  sendFile(res, await pdf.tableReport({ company, ...report }), 'my-attendance.pdf', 'application/pdf');
});

router.get('/payroll', async (req, res) => {
  const id = needEmployee(req);
  const rows = await db.many(
    `SELECT i.id, i.days_worked, i.overtime_hours, i.gross_pay, i.total_deductions, i.net_pay, i.payment_status, i.payment_date, i.payment_method,
            p.payroll_code, p.period_type, p.period_start, p.period_end, p.pay_date, p.status
       FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id
      WHERE i.employee_id = $1 AND p.status <> 'draft' ORDER BY p.period_end DESC`, [id]);
  const sec = await settingsLib.get('security');
  res.json({ rows, can_download: sec.worker_can_download_payslips });
});

router.get('/payroll/:itemId', async (req, res) => {
  const id = needEmployee(req);
  const data = await payslipData(idParam(req.params.itemId));
  if (!data || data.items[0].employee_id !== id || data.payroll.status === 'draft') throw notFound('Payslip');
  res.json({ payroll: data.payroll, item: data.items[0] });
});

router.get('/payroll/:itemId/payslip.pdf', async (req, res) => {
  const id = needEmployee(req);
  const sec = await settingsLib.get('security');
  if (!sec.worker_can_download_payslips) throw forbidden('Payslip downloads are disabled by the administrator');
  const data = await payslipData(idParam(req.params.itemId));
  if (!data || data.items[0].employee_id !== id || data.payroll.status === 'draft') throw notFound('Payslip');
  const company = await settingsLib.get('company');
  sendFile(res, await pdf.payslips({ company, payroll: data.payroll, items: data.items }), `payslip-${data.payroll.payroll_code}.pdf`, 'application/pdf');
});

router.get('/projects', async (req, res) => {
  const id = needEmployee(req);
  res.json(await db.many(
    `SELECT a.id, a.role, a.start_date, a.end_date, a.is_active, pr.project_code, pr.name, pr.location, pr.client_name, pr.status, pr.description,
            pr.start_date AS project_start, pr.expected_end_date
       FROM project_assignments a JOIN projects pr ON pr.id = a.project_id WHERE a.employee_id = $1 ORDER BY a.is_active DESC, a.start_date DESC`, [id]));
});

async function announcementsFor(employeeId, limit = 50) {
  return db.many(
    `SELECT an.id, an.title, an.message, an.category, an.priority, an.is_pinned, an.created_at, an.expires_on, pr.name AS project_name
       FROM announcements an LEFT JOIN projects pr ON pr.id = an.project_id
      WHERE (an.expires_on IS NULL OR an.expires_on >= $2)
        AND (an.project_id IS NULL OR EXISTS (SELECT 1 FROM project_assignments a WHERE a.project_id = an.project_id AND a.employee_id = $1 AND a.is_active))
      ORDER BY an.is_pinned DESC, an.created_at DESC LIMIT $3`, [employeeId, T.today(), limit]);
}
router.get('/announcements', async (req, res) => {
  if (!req.user.employee_id) {
    return res.json(await db.many(`SELECT * FROM announcements WHERE expires_on IS NULL OR expires_on >= $1 ORDER BY is_pinned DESC, created_at DESC LIMIT 50`, [T.today()]));
  }
  res.json(await announcementsFor(req.user.employee_id));
});

router.get('/cash-advances', async (req, res) => {
  const id = needEmployee(req);
  res.json(await db.many(
    `SELECT id, type, amount, transaction_date, description, deduction_per_payroll, amount_paid, status, (amount - amount_paid) AS balance
       FROM cash_advances WHERE employee_id = $1 AND status <> 'cancelled' ORDER BY transaction_date DESC`, [id]));
});

router.get('/leaves', async (req, res) => {
  const id = needEmployee(req);
  const sec = await settingsLib.get('security');
  res.json({ rows: await db.many('SELECT * FROM leave_requests WHERE employee_id = $1 ORDER BY start_date DESC', [id]), can_request: sec.worker_can_request_leave });
});

router.post('/leaves', async (req, res) => {
  const id = needEmployee(req);
  const sec = await settingsLib.get('security');
  if (!sec.worker_can_request_leave) throw forbidden('Leave requests through the app are disabled. Please see your administrator.');
  const d = validate(req.body, {
    leave_type: { type: 'enum', values: ['sick', 'vacation', 'emergency', 'unpaid'], required: true },
    start_date: { type: 'date', required: true }, end_date: { type: 'date', required: true },
    reason: { type: 'string', required: true, max: 500 },
  });
  const days = leaveDays(d.start_date, d.end_date);
  const overlap = await db.one(`SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved') AND start_date <= $3 AND end_date >= $2`, [id, d.start_date, d.end_date]);
  if (overlap) throw bad('You already have a pending or approved leave request on those dates');
  const row = await db.one(
    `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [id, d.leave_type, d.start_date, d.end_date, days, d.reason, req.user.id]);
  await audit.log(req, 'leave.request', 'leave_request', row.id, `${req.user.full_name} requested ${d.leave_type} leave ${d.start_date} to ${d.end_date}`);
  res.status(201).json(row);
});

router.post('/leaves/:id/cancel', async (req, res) => {
  const id = needEmployee(req);
  const row = await db.one(`UPDATE leave_requests SET status = 'cancelled' WHERE id = $1 AND employee_id = $2 AND status = 'pending' RETURNING *`, [idParam(req.params.id), id]);
  if (!row) throw bad('Only your pending requests can be cancelled');
  await audit.log(req, 'leave.cancel', 'leave_request', row.id, `${req.user.full_name} cancelled a leave request`);
  res.json(row);
});

function leaveDays(start, end) {
  if (end < start) throw bad('End date must be on or after start date');
  const n = T.eachDay(start, end).length;
  if (n > 60) throw bad('A leave request cannot be longer than 60 days');
  return n;
}

module.exports = router;
module.exports.leaveDays = leaveDays;
