'use strict';
/**
 * Backup & restore (Super Admin only).
 *  - Full JSON backup of all company data tables (Auth users are managed by Supabase and are not included).
 *  - Restore replaces company data inside ONE transaction; any error rolls everything back.
 *  - Excel exports of employees / attendance / payroll for record keeping.
 */
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate } = require('../lib/validate');
const { bad } = require('../lib/errors');
const { sendFile } = require('../lib/http');
const { usernameToEmail } = require('../lib/supabase');
const excel = require('../services/excel');

// Parent tables first (restore order); deletion runs in reverse.
const TABLES = ['positions', 'work_schedules', 'employees', 'projects', 'project_assignments', 'holidays', 'attendance', 'scan_logs', 'leave_requests',
  'cash_advances', 'payroll', 'payroll_items', 'payroll_adjustments', 'cash_advance_payments', 'announcements', 'company_settings', 'app_versions', 'activity_logs'];
const PROFILE_COLS = ['id', 'username', 'full_name', 'role', 'employee_id', 'is_active'];

router.get('/export', async (req, res) => {
  const data = {};
  for (const t of TABLES) data[t] = await db.many(`SELECT * FROM ${t} ORDER BY 1`);
  data.profiles = await db.many(`SELECT ${PROFILE_COLS.join(', ')} FROM profiles`);
  const backup = { app: 'BuildForce', format: 1, created_at: new Date().toISOString(), timezone: 'Asia/Manila', tables: data };
  await settingsLib.set('backup', { last_backup_at: new Date().toISOString() }, req.user.id);
  await audit.log(req, 'backup.export', 'backup', null, 'Downloaded a full database backup');
  sendFile(res, Buffer.from(JSON.stringify(backup)), `buildforce-backup-${T.today()}.json`, 'application/json');
});

router.post('/restore', async (req, res) => {
  const d = validate(req.body, { confirm: { type: 'string', required: true }, password: { type: 'string', required: true }, backup: { type: 'raw', required: true } });
  if (d.confirm !== 'RESTORE') throw bad('Type RESTORE to confirm');
  // re-authenticate the super admin
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: process.env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: usernameToEmail(req.user.username), password: d.password }),
  });
  if (!r.ok) throw bad('Password is incorrect');
  const b = d.backup;
  if (!b || b.app !== 'BuildForce' || !b.tables || typeof b.tables !== 'object') throw bad('This file is not a valid BuildForce backup');
  for (const t of TABLES) if (b.tables[t] !== undefined && !Array.isArray(b.tables[t])) throw bad(`Backup table ${t} is invalid`);

  const summary = await db.tx(async (c) => {
    const out = {};
    const profileIds = new Set((await c.many('SELECT id FROM profiles')).map((x) => x.id));
    // keep profile links safe: unlink employees first
    await c.query('UPDATE profiles SET employee_id = NULL');
    for (const t of [...TABLES].reverse()) await c.query(`DELETE FROM ${t}`);
    for (const t of TABLES) {
      const rows = b.tables[t] || [];
      if (!rows.length) { out[t] = 0; continue; }
      const cols = (await c.many(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t]));
      const valid = new Map(cols.map((x) => [x.column_name, x.data_type]));
      for (const row of rows) {
        const keys = Object.keys(row).filter((k) => valid.has(k));
        const vals = keys.map((k) => {
          const v = row[k];
          const type = valid.get(k);
          if (type === 'uuid' && v && !profileIds.has(v)) return null; // account no longer exists
          return type === 'jsonb' && v !== null ? JSON.stringify(v) : v;
        });
        await c.query(`INSERT INTO ${t} (${keys.map((k) => `"${k}"`).join(',')}) OVERRIDING SYSTEM VALUE VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})`, vals);
      }
      out[t] = rows.length;
      // move identity sequences past restored ids
      if (valid.has('id') && valid.get('id') === 'bigint') {
        await c.query(`SELECT setval(pg_get_serial_sequence('public.${t}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${t}), 1))`);
      }
    }
    await c.query(`SELECT setval('employee_code_seq', GREATEST(1, (SELECT COALESCE(MAX(NULLIF(regexp_replace(employee_code, '\\D', '', 'g'), '')::int), 0) FROM employees)))`);
    await c.query(`SELECT setval('project_code_seq', GREATEST(1, (SELECT COALESCE(MAX(NULLIF(regexp_replace(project_code, '\\D', '', 'g'), '')::int), 0) FROM projects)))`);
    // re-link existing login accounts to restored employees
    for (const p of b.tables.profiles || []) {
      if (p.employee_id) await c.query('UPDATE profiles SET employee_id = $2 WHERE id = $1 AND EXISTS (SELECT 1 FROM employees WHERE id = $2)', [p.id, p.employee_id]);
    }
    await audit.log(req, 'backup.restore', 'backup', null, `Restored database from backup created ${b.created_at}`, { newValues: out, conn: c });
    return out;
  });
  res.json({ ok: true, restored: summary });
});

router.get('/export/:what', async (req, res) => {
  const what = req.params.what;
  const company = await settingsLib.get('company');
  let sheet;
  if (what === 'employees') {
    const rows = await db.many(`SELECT e.*, p.name AS position FROM employees e LEFT JOIN positions p ON p.id = e.position_id ORDER BY e.employee_code`);
    sheet = { name: 'Employees', title: 'Employee Records', columns: ['employee_code', 'first_name', 'middle_name', 'last_name', 'suffix', 'gender', 'birthday', 'address', 'contact_number', 'emergency_contact_name', 'emergency_contact_number', 'position', 'employment_type', 'date_hired', 'status', 'salary_type', 'daily_wage', 'hourly_rate', 'allowance_per_day', 'deduction_per_payroll', 'notes', 'archived_at'].map((k) => ({ key: k, label: k })), rows };
  } else if (what === 'attendance') {
    const rows = (await db.many(`SELECT a.*, e.employee_code, e.first_name || ' ' || e.last_name AS name, pr.name AS project FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN projects pr ON pr.id = a.project_id ORDER BY a.work_date, e.employee_code`))
      .map((r) => ({ ...r, time_in: r.time_in ? T.fmtDateTime(r.time_in) : '', time_out: r.time_out ? T.fmtDateTime(r.time_out) : '' }));
    sheet = { name: 'Attendance', title: 'Attendance Records (Asia/Manila time)', columns: ['work_date', 'employee_code', 'name', 'project', 'time_in', 'time_out', 'time_in_method', 'time_in_device', 'total_hours', 'regular_hours', 'overtime_hours', 'overtime_approved', 'late_minutes', 'undertime_minutes', 'day_fraction', 'status', 'is_manual', 'remarks'].map((k) => ({ key: k, label: k })), rows };
  } else if (what === 'payroll') {
    const rows = await db.many(`SELECT p.payroll_code, p.period_type, p.period_start, p.period_end, p.status, e.employee_code, e.first_name || ' ' || e.last_name AS name, i.* FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id JOIN employees e ON e.id = i.employee_id ORDER BY p.period_start, e.employee_code`);
    sheet = { name: 'Payroll', title: 'Payroll Records', columns: ['payroll_code', 'period_type', 'period_start', 'period_end', 'status', 'employee_code', 'name', 'days_worked', 'overtime_hours', 'basic_pay', 'holiday_pay', 'overtime_pay', 'allowances', 'bonuses', 'gross_pay', 'cash_advance_deduction', 'total_deductions', 'net_pay', 'payment_status', 'payment_date', 'payment_method', 'payment_reference'].map((k) => ({ key: k, label: k, money: /pay$|allowances|bonuses|deduction/.test(k) && !/status|date|method/.test(k) })), rows };
  } else throw bad('Choose employees, attendance or payroll');
  await audit.log(req, 'backup.export_records', 'backup', what, `Exported ${what} records to Excel`);
  sendFile(res, await excel.workbook([sheet], company.name), `${what}-${T.today()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

module.exports = router;
