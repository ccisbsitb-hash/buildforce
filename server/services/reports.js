'use strict';
/**
 * Report definitions. Each returns { title, subtitle, columns, rows, totals?, layout? }
 * and can be rendered as JSON (preview/print), Excel, CSV or PDF.
 */
const db = require('../lib/db');
const T = require('../lib/time');
const settingsLib = require('../lib/settings');
const { bad } = require('../lib/errors');
const { displayStatus } = require('./attendance');

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const lbl = (s) => (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : '');
const NAME = `(e.last_name || ', ' || e.first_name || COALESCE(' ' || e.suffix, ''))`;

function range(f) {
  const from = f.from || T.today();
  const to = f.to || from;
  if (to < from) throw bad('"To" date must be on or after "From" date');
  if (T.eachDay(from, to).length > 370) throw bad('Date range cannot exceed one year');
  return { from, to };
}
async function projectName(id) {
  if (!id) return null;
  const p = await db.one('SELECT name FROM projects WHERE id = $1', [id]);
  return p ? p.name : null;
}

/** Absent workers between dates: scheduled workday, active, hired, no attendance, no approved leave, not a holiday. */
async function absences(from, to, { project_id, employee_id } = {}) {
  const att = await settingsLib.get('attendance');
  const params = [];
  let where = `e.archived_at IS NULL AND e.status IN ('active','on_leave')`;
  if (employee_id) { params.push(employee_id); where += ` AND e.id = $${params.length}`; }
  if (project_id) { params.push(project_id); where += ` AND EXISTS (SELECT 1 FROM project_assignments a WHERE a.employee_id = e.id AND a.is_active AND a.project_id = $${params.length})`; }
  const emps = await db.many(
    `SELECT e.id, e.employee_code, ${NAME} AS name, e.date_hired, e.contact_number, p.name AS position_name, ws.rest_days, ws.time_in AS sched_in, ws.grace_minutes AS sched_grace, pr.name AS project_name
       FROM employees e LEFT JOIN positions p ON p.id = e.position_id
       LEFT JOIN work_schedules ws ON ws.id = e.schedule_id AND ws.is_active
       LEFT JOIN project_assignments a ON a.employee_id = e.id AND a.is_active
       LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE ${where} ORDER BY name`, params);
  if (!emps.length) return [];
  const ids = emps.map((e) => e.id);
  const attRows = await db.many('SELECT employee_id, work_date FROM attendance WHERE employee_id = ANY($1::bigint[]) AND work_date BETWEEN $2 AND $3', [ids, from, to]);
  const present = new Set(attRows.map((a) => `${a.employee_id}|${a.work_date}`));
  const leaves = await db.many(`SELECT employee_id, start_date, end_date FROM leave_requests WHERE status = 'approved' AND employee_id = ANY($1::bigint[]) AND start_date <= $3 AND end_date >= $2`, [ids, from, to]);
  const hol = new Set((await db.many('SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN $1 AND $2', [from, to])).map((h) => h.holiday_date));
  const today = T.today();
  const last = to < today ? to : today;
  const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
  const nowMin = toMin(T.local(new Date()).time);
  const out = [];
  for (const d of last >= from ? T.eachDay(from, last) : []) {
    if (hol.has(d)) continue;
    const wd = T.weekday(d);
    for (const e of emps) {
      if (e.date_hired && d < e.date_hired) continue;
      if ((e.rest_days || att.rest_days).includes(wd)) continue;
      if (present.has(`${e.id}|${d}`)) continue;
      if (leaves.some((l) => l.employee_id === e.id && d >= l.start_date && d <= l.end_date)) continue;
      // today: only absent once their shift start + grace period has passed
      if (d === today && nowMin < toMin(e.sched_in || att.time_in) + Number(e.sched_grace ?? att.grace_minutes)) continue;
      out.push({ date: d, ...e });
    }
  }
  return out;
}

const ATT_COLS = [
  { key: 'work_date', label: 'Date', width: 1 }, { key: 'employee_code', label: 'Employee ID', width: 1 }, { key: 'name', label: 'Worker Name', width: 2 },
  { key: 'position', label: 'Position', width: 1.4 }, { key: 'project', label: 'Project', width: 1.6 }, { key: 'time_in', label: 'Time In', width: 0.9 },
  { key: 'time_out', label: 'Time Out', width: 0.9 }, { key: 'total_hours', label: 'Total Hours', width: 0.8, align: 'right' },
  { key: 'overtime_hours', label: 'OT Hrs', width: 0.6, align: 'right' }, { key: 'late_minutes', label: 'Late (min)', width: 0.7, align: 'right' },
  { key: 'status', label: 'Status', width: 0.9 },
];

async function attendanceRows(from, to, f = {}) {
  const params = [from, to];
  let where = 'a.work_date BETWEEN $1 AND $2';
  if (f.project_id) { params.push(f.project_id); where += ` AND a.project_id = $${params.length}`; }
  if (f.employee_id) { params.push(f.employee_id); where += ` AND a.employee_id = $${params.length}`; }
  const rows = await db.many(
    `SELECT a.*, e.employee_code, ${NAME} AS name, p.name AS position, pr.name AS project
       FROM attendance a JOIN employees e ON e.id = a.employee_id
       LEFT JOIN positions p ON p.id = e.position_id LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE ${where} ORDER BY a.work_date, name`, params);
  const today = T.today();
  return rows.map((r) => ({
    ...r, time_in: T.fmtTime(r.time_in), time_out: T.fmtTime(r.time_out) || '—', status: lbl(displayStatus(r, today)) + (r.late_minutes && r.status !== 'late' ? ' (late)' : ''),
    project: r.project || '—', position: r.position || '—',
  }));
}

const reports = {
  daily_attendance: {
    title: 'Daily Attendance Report', filters: ['date', 'project'],
    async run(f) {
      const d = f.date || T.today();
      const rows = await attendanceRows(d, d, f);
      const abs = await absences(d, d, f);
      for (const a of abs) rows.push({ work_date: d, employee_code: a.employee_code, name: a.name, position: a.position_name || '—', project: a.project_name || '—', time_in: '—', time_out: '—', total_hours: 0, overtime_hours: 0, late_minutes: 0, status: 'Absent' });
      return {
        title: `Daily Attendance — ${T.fmtDate(d)}`, subtitle: await sub(f), columns: ATT_COLS, rows,
        totals: { name: `Present: ${rows.length - abs.length}   Absent: ${abs.length}`, total_hours: r2(sum(rows, 'total_hours')), overtime_hours: r2(sum(rows, 'overtime_hours')), late_minutes: sum(rows, 'late_minutes') },
      };
    },
  },
  weekly_attendance: {
    title: 'Weekly Attendance Report', filters: ['date', 'project'],
    async run(f) {
      const start = T.startOfWeek(f.date || T.today());
      const days = T.eachDay(start, T.addDays(start, 6));
      const recs = await attendanceRows(start, days[6], f);
      const map = new Map();
      for (const r of recs) {
        if (!map.has(r.employee_id)) map.set(r.employee_id, { employee_code: r.employee_code, name: r.name, position: r.position, total: 0, ot: 0, days: 0 });
        const m = map.get(r.employee_id);
        m[r.work_date] = r.total_hours ? `${r.total_hours}h` : (r.time_out === '—' ? 'IN' : '0h');
        m.total += Number(r.total_hours); m.ot += Number(r.overtime_hours); m.days += Number(r.day_fraction);
      }
      const rows = [...map.values()].sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ ...m, total: r2(m.total), ot: r2(m.ot) }));
      const columns = [{ key: 'employee_code', label: 'Employee ID' }, { key: 'name', label: 'Worker Name', width: 2 },
        ...days.map((d) => ({ key: d, label: new Date(d + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', day: 'numeric' }), width: 0.7 })),
        { key: 'days', label: 'Paid Days', width: 0.7 }, { key: 'total', label: 'Total Hrs', width: 0.7 }, { key: 'ot', label: 'OT Hrs', width: 0.6 }];
      return { title: `Weekly Attendance — ${T.fmtDate(start)} to ${T.fmtDate(days[6])}`, subtitle: await sub(f), columns, rows, layout: 'landscape' };
    },
  },
  monthly_attendance: {
    title: 'Monthly Attendance Summary', filters: ['month', 'project'],
    async run(f) {
      const month = f.month || T.today().slice(0, 7);
      const from = `${month}-01`;
      const to = T.addDays(T.addDays(from, 32).slice(0, 8) + '01', -1);
      const recs = await attendanceRows(from, to, f);
      const abs = await absences(from, to, f);
      const map = new Map();
      const get = (id, r) => { if (!map.has(id)) map.set(id, { employee_code: r.employee_code, name: r.name, position: r.position || r.position_name || '—', days: 0, half: 0, late: 0, late_min: 0, early: 0, absent: 0, hours: 0, ot: 0, incomplete: 0 }); return map.get(id); };
      for (const r of recs) {
        const m = get(r.employee_id, r);
        m.days += Number(r.day_fraction); if (r.day_fraction === 0.5) m.half++; if (r.late_minutes) { m.late++; m.late_min += r.late_minutes; }
        if (r.undertime_minutes) m.early++; if (!r.time_out || r.time_out === '—') m.incomplete++;
        m.hours += Number(r.total_hours); m.ot += Number(r.overtime_hours);
      }
      for (const a of abs) get(a.id, a).absent++;
      const rows = [...map.values()].sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ ...m, hours: r2(m.hours), ot: r2(m.ot) }));
      const columns = [{ key: 'employee_code', label: 'Employee ID' }, { key: 'name', label: 'Worker Name', width: 2 }, { key: 'position', label: 'Position', width: 1.3 },
        { key: 'days', label: 'Paid Days' }, { key: 'half', label: 'Half Days' }, { key: 'late', label: 'Times Late' }, { key: 'late_min', label: 'Late Min' },
        { key: 'early', label: 'Early Outs' }, { key: 'absent', label: 'Absences' }, { key: 'incomplete', label: 'Incomplete' }, { key: 'hours', label: 'Total Hrs' }, { key: 'ot', label: 'OT Hrs' }];
      const totals = { name: 'TOTAL' }; for (const k of ['days', 'half', 'late', 'late_min', 'early', 'absent', 'incomplete', 'hours', 'ot']) totals[k] = r2(sum(rows, k));
      return { title: `Monthly Attendance — ${new Date(from + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'long', year: 'numeric' })}`, subtitle: await sub(f), columns, rows, totals, layout: 'landscape' };
    },
  },
  employee_attendance: {
    title: 'Employee Attendance History', filters: ['from', 'to', 'employee'], requires: ['employee_id'],
    async run(f) {
      const { from, to } = range(f);
      const emp = await db.one(`SELECT e.employee_code, ${NAME} AS name FROM employees e WHERE e.id = $1`, [f.employee_id]);
      if (!emp) throw bad('Employee not found');
      const rows = await attendanceRows(from, to, { employee_id: f.employee_id });
      const abs = await absences(from, to, { employee_id: f.employee_id });
      for (const a of abs) rows.push({ work_date: a.date, employee_code: a.employee_code, name: a.name, position: a.position_name || '—', project: '—', time_in: '—', time_out: '—', total_hours: 0, overtime_hours: 0, late_minutes: 0, status: 'Absent' });
      rows.sort((a, b) => (a.work_date < b.work_date ? -1 : 1));
      return {
        title: `Attendance History — ${emp.name} (${emp.employee_code})`, subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)}`,
        columns: ATT_COLS.filter((c) => !['employee_code', 'name'].includes(c.key)), rows,
        totals: { work_date: 'TOTAL', total_hours: r2(sum(rows, 'total_hours')), overtime_hours: r2(sum(rows, 'overtime_hours')), late_minutes: sum(rows, 'late_minutes'), status: `${abs.length} absent` },
      };
    },
  },
  late_arrivals: {
    title: 'Late Arrivals Report', filters: ['from', 'to', 'project', 'employee'],
    async run(f) {
      const { from, to } = range(f);
      const rows = (await attendanceRows(from, to, f)).filter((r) => r.late_minutes > 0);
      return { title: 'Late Arrivals Report', subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)}${await sub(f, ' • ')}`, columns: ATT_COLS, rows, totals: { name: `${rows.length} late arrival(s)`, late_minutes: sum(rows, 'late_minutes') } };
    },
  },
  absences: {
    title: 'Absences Report', filters: ['from', 'to', 'project', 'employee'],
    async run(f) {
      const { from, to } = range(f);
      const rows = (await absences(from, to, f)).map((a) => ({ date: a.date, weekday: new Date(a.date + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'long' }), employee_code: a.employee_code, name: a.name, position: a.position_name || '—', project: a.project_name || '—' }));
      return { title: 'Absences Report', subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)} • scheduled workdays without attendance or approved leave${await sub(f, ' • ')}`,
        columns: [{ key: 'date', label: 'Date' }, { key: 'weekday', label: 'Day' }, { key: 'employee_code', label: 'Employee ID' }, { key: 'name', label: 'Worker Name', width: 2 }, { key: 'position', label: 'Position', width: 1.4 }, { key: 'project', label: 'Project', width: 1.6 }],
        rows, totals: { name: `${rows.length} absence(s)` } };
    },
  },
  overtime: {
    title: 'Overtime Report', filters: ['from', 'to', 'project', 'employee'],
    async run(f) {
      const { from, to } = range(f);
      const rows = (await attendanceRows(from, to, f)).filter((r) => Number(r.overtime_hours) > 0).map((r) => ({ ...r, ot_status: r.overtime_approved ? 'Approved' : 'Pending approval' }));
      const cols = [...ATT_COLS.filter((c) => c.key !== 'late_minutes' && c.key !== 'status'), { key: 'ot_status', label: 'OT Status', width: 1 }];
      return { title: 'Overtime Report', subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)}${await sub(f, ' • ')}`, columns: cols, rows,
        totals: { name: 'TOTAL', overtime_hours: r2(sum(rows, 'overtime_hours')), ot_status: `Approved: ${r2(sum(rows.filter((r) => r.overtime_approved), 'overtime_hours'))} hrs` } };
    },
  },
  payroll: {
    title: 'Payroll Register', filters: ['payroll'], requires: ['payroll_id'],
    async run(f) {
      const p = await db.one('SELECT p.*, pr.name AS project_name FROM payroll p LEFT JOIN projects pr ON pr.id = p.project_id WHERE p.id = $1', [f.payroll_id]);
      if (!p) throw bad('Payroll not found');
      const rows = (await db.many(
        `SELECT i.*, e.employee_code, ${NAME} AS name, pos.name AS position FROM payroll_items i JOIN employees e ON e.id = i.employee_id
           LEFT JOIN positions pos ON pos.id = e.position_id WHERE i.payroll_id = $1 ORDER BY name`, [p.id]))
        .map((r) => ({ ...r, rate: r.salary_type === 'hourly' ? `₱${r.hourly_rate}/hr` : `₱${r.daily_wage}/day`, payment: r.payment_status === 'paid' ? `Paid ${r.payment_date} (${lbl(r.payment_method)})` : 'Unpaid' }));
      const money = ['basic_pay', 'holiday_pay', 'overtime_pay', 'allowances', 'bonuses', 'gross_pay', 'cash_advance_deduction', 'total_deductions', 'net_pay'];
      const columns = [{ key: 'employee_code', label: 'ID', width: 0.8 }, { key: 'name', label: 'Worker Name', width: 1.8 }, { key: 'rate', label: 'Rate', width: 0.9 },
        { key: 'days_worked', label: 'Days', width: 0.5 }, { key: 'overtime_hours', label: 'OT Hrs', width: 0.5 },
        { key: 'basic_pay', label: 'Basic', money: true }, { key: 'holiday_pay', label: 'Holiday', money: true }, { key: 'overtime_pay', label: 'Overtime', money: true },
        { key: 'allowances', label: 'Allowances', money: true }, { key: 'bonuses', label: 'Bonuses', money: true }, { key: 'gross_pay', label: 'Gross', money: true },
        { key: 'cash_advance_deduction', label: 'Cash Adv.', money: true }, { key: 'total_deductions', label: 'Deductions', money: true }, { key: 'net_pay', label: 'Net Pay', money: true },
        { key: 'payment', label: 'Payment', width: 1.2 }];
      const totals = { name: `TOTAL (${rows.length} workers)`, days_worked: r2(sum(rows, 'days_worked')), overtime_hours: r2(sum(rows, 'overtime_hours')) };
      for (const k of money) totals[k] = r2(sum(rows, k));
      return { title: `Payroll Register — ${p.payroll_code}`, subtitle: `${lbl(p.period_type)} • ${T.fmtDate(p.period_start)} to ${T.fmtDate(p.period_end)} • Status: ${lbl(p.status)}${p.project_name ? ' • Project: ' + p.project_name : ''}`, columns, rows, totals, layout: 'landscape' };
    },
  },
  salary_expenses: {
    title: 'Salary Expenses Report', filters: ['from', 'to'],
    async run(f) {
      const { from, to } = range({ from: f.from || T.today().slice(0, 4) + '-01-01', to: f.to || T.today() });
      const rows = (await db.many(
        `SELECT p.payroll_code, p.period_type, p.period_start, p.period_end, p.status, pr.name AS project,
                COUNT(i.id)::int AS workers, COALESCE(SUM(i.gross_pay),0) AS gross, COALESCE(SUM(i.total_deductions),0) AS deductions,
                COALESCE(SUM(i.net_pay),0) AS net, COALESCE(SUM(i.net_pay) FILTER (WHERE i.payment_status='paid'),0) AS paid
           FROM payroll p LEFT JOIN payroll_items i ON i.payroll_id = p.id LEFT JOIN projects pr ON pr.id = p.project_id
          WHERE p.period_end >= $1 AND p.period_start <= $2 GROUP BY p.id, pr.name ORDER BY p.period_start`, [from, to]))
        .map((r) => ({ ...r, period: `${r.period_start} – ${r.period_end}`, period_type: lbl(r.period_type), status: lbl(r.status), project: r.project || 'All', unpaid: r2(r.net - r.paid) }));
      const columns = [{ key: 'payroll_code', label: 'Payroll' }, { key: 'period_type', label: 'Type' }, { key: 'period', label: 'Period', width: 1.6 }, { key: 'project', label: 'Project', width: 1.2 },
        { key: 'workers', label: 'Workers', width: 0.6 }, { key: 'gross', label: 'Gross', money: true }, { key: 'deductions', label: 'Deductions', money: true },
        { key: 'net', label: 'Net', money: true }, { key: 'paid', label: 'Paid', money: true }, { key: 'unpaid', label: 'Unpaid', money: true }, { key: 'status', label: 'Status' }];
      const totals = { payroll_code: 'TOTAL', workers: '' }; for (const k of ['gross', 'deductions', 'net', 'paid', 'unpaid']) totals[k] = r2(sum(rows, k));
      return { title: 'Salary Expenses Report', subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)}`, columns, rows, totals, layout: 'landscape' };
    },
  },
  cash_advances: {
    title: 'Cash Advances & Deductions Report', filters: ['employee', 'ca_status'],
    async run(f) {
      const params = []; let where = 'TRUE';
      if (f.employee_id) { params.push(f.employee_id); where += ` AND c.employee_id = $${params.length}`; }
      if (f.status) { params.push(f.status); where += ` AND c.status = $${params.length}`; }
      const rows = (await db.many(
        `SELECT c.*, e.employee_code, ${NAME} AS name, pf.full_name AS recorded_by_name FROM cash_advances c JOIN employees e ON e.id = c.employee_id
           LEFT JOIN profiles pf ON pf.id = c.recorded_by WHERE ${where} ORDER BY c.transaction_date DESC`, params))
        .map((r) => ({ ...r, type: lbl(r.type), status: lbl(r.status), balance: r.status === 'cancelled' ? 0 : r2(r.amount - r.amount_paid) }));
      const columns = [{ key: 'transaction_date', label: 'Date' }, { key: 'employee_code', label: 'ID' }, { key: 'name', label: 'Employee', width: 1.8 }, { key: 'type', label: 'Type' },
        { key: 'description', label: 'Description', width: 2 }, { key: 'amount', label: 'Amount', money: true }, { key: 'deduction_per_payroll', label: 'Per Payroll', money: true },
        { key: 'amount_paid', label: 'Paid', money: true }, { key: 'balance', label: 'Balance', money: true }, { key: 'status', label: 'Status' }, { key: 'recorded_by_name', label: 'Recorded By', width: 1.2 }];
      return { title: 'Cash Advances & Deductions Report', subtitle: f.status ? `Status: ${lbl(f.status)}` : 'All transactions', columns, rows, layout: 'landscape',
        totals: { name: 'TOTAL', amount: r2(sum(rows, 'amount')), amount_paid: r2(sum(rows, 'amount_paid')), balance: r2(sum(rows, 'balance')) } };
    },
  },
  project_labor: {
    title: 'Project Labor Expenses', filters: ['from', 'to', 'project'],
    async run(f) {
      const { from, to } = range({ from: f.from || T.today().slice(0, 8) + '01', to: f.to || T.today() });
      const rows = await projectLabor(from, to, f.project_id);
      const columns = f.project_id
        ? [{ key: 'employee_code', label: 'ID' }, { key: 'name', label: 'Worker Name', width: 2 }, { key: 'position', label: 'Position', width: 1.3 }, { key: 'days', label: 'Man-days' }, { key: 'hours', label: 'Hours' }, { key: 'ot_hours', label: 'Approved OT Hrs' }, { key: 'basic', label: 'Basic Labor', money: true }, { key: 'ot_pay', label: 'OT Labor', money: true }, { key: 'total', label: 'Total Labor Cost', money: true }]
        : [{ key: 'project_code', label: 'Code' }, { key: 'project', label: 'Project', width: 2 }, { key: 'status', label: 'Status' }, { key: 'workers', label: 'Workers' }, { key: 'days', label: 'Man-days' }, { key: 'hours', label: 'Hours' }, { key: 'ot_hours', label: 'Approved OT Hrs' }, { key: 'basic', label: 'Basic Labor', money: true }, { key: 'ot_pay', label: 'OT Labor', money: true }, { key: 'total', label: 'Total Labor Cost', money: true }];
      const totals = { [f.project_id ? 'name' : 'project']: 'TOTAL' }; for (const k of ['days', 'hours', 'ot_hours', 'basic', 'ot_pay', 'total']) totals[k] = r2(sum(rows, k));
      return { title: 'Project Labor Expenses', subtitle: `${T.fmtDate(from)} to ${T.fmtDate(to)} • computed from completed attendance × each worker's wage rate${await sub(f, ' • ')}`, columns, rows, totals, layout: 'landscape' };
    },
  },
  employee_records: {
    title: 'Employee Records', filters: ['emp_status', 'project'],
    async run(f) {
      const params = []; let where = 'e.archived_at IS NULL';
      if (f.status === 'archived') where = 'e.archived_at IS NOT NULL';
      else if (f.status) { params.push(f.status); where += ` AND e.status = $${params.length}`; }
      if (f.project_id) { params.push(f.project_id); where += ` AND a.project_id = $${params.length}`; }
      const rows = (await db.many(
        `SELECT e.*, ${NAME} AS name, p.name AS position, pr.name AS project FROM employees e LEFT JOIN positions p ON p.id = e.position_id
           LEFT JOIN project_assignments a ON a.employee_id = e.id AND a.is_active LEFT JOIN projects pr ON pr.id = a.project_id
          WHERE ${where} ORDER BY e.employee_code`, params))
        .map((r) => ({ ...r, employment_type: lbl(r.employment_type), status: lbl(r.status), gender: lbl(r.gender), age: T.age(r.birthday), project: r.project || '—', rate: r.salary_type === 'hourly' ? r.hourly_rate : r.daily_wage, salary_type: lbl(r.salary_type) }));
      const columns = [{ key: 'employee_code', label: 'ID' }, { key: 'name', label: 'Name', width: 2 }, { key: 'position', label: 'Position', width: 1.3 }, { key: 'employment_type', label: 'Type', width: 1.1 },
        { key: 'status', label: 'Status' }, { key: 'gender', label: 'Gender', width: 0.7 }, { key: 'age', label: 'Age', width: 0.5 }, { key: 'contact_number', label: 'Contact', width: 1.2 },
        { key: 'date_hired', label: 'Hired' }, { key: 'project', label: 'Project', width: 1.4 }, { key: 'salary_type', label: 'Pay', width: 0.7 }, { key: 'rate', label: 'Rate', money: true }];
      return { title: 'Employee Records', subtitle: `${rows.length} employee(s)${f.status ? ' • ' + lbl(f.status) : ''}${await sub(f, ' • ')}`, columns, rows, layout: 'landscape' };
    },
  },
};

async function projectLabor(from, to, projectId) {
  const pay = await settingsLib.get('payroll');
  const att = await settingsLib.get('attendance');
  const params = [from, to];
  let where = 'a.work_date BETWEEN $1 AND $2 AND a.time_out IS NOT NULL AND a.project_id IS NOT NULL';
  if (projectId) { params.push(projectId); where += ` AND a.project_id = $${params.length}`; }
  const recs = await db.many(
    `SELECT a.*, e.employee_code, ${NAME} AS name, e.salary_type, e.daily_wage, e.hourly_rate, e.overtime_multiplier, pos.name AS position,
            pr.project_code, pr.name AS project, pr.status AS project_status, COALESCE(ws.required_hours, $${params.length + 1}) AS req_hours, h.type AS holiday_type
       FROM attendance a JOIN employees e ON e.id = a.employee_id JOIN projects pr ON pr.id = a.project_id
       LEFT JOIN positions pos ON pos.id = e.position_id LEFT JOIN work_schedules ws ON ws.id = e.schedule_id
       LEFT JOIN holidays h ON h.holiday_date = a.work_date
      WHERE ${where}`, [...params, att.required_hours]);
  const group = new Map();
  for (const r of recs) {
    const key = projectId ? r.employee_id : r.project_id;
    if (!group.has(key)) group.set(key, projectId
      ? { employee_code: r.employee_code, name: r.name, position: r.position || '—', days: 0, hours: 0, ot_hours: 0, basic: 0, ot_pay: 0 }
      : { project_code: r.project_code, project: r.project, status: lbl(r.project_status), workers: new Set(), days: 0, hours: 0, ot_hours: 0, basic: 0, ot_pay: 0 });
    const g = group.get(key);
    const mult = r.holiday_type === 'regular' ? pay.regular_holiday_multiplier : r.holiday_type === 'special' ? pay.special_holiday_multiplier : 1;
    const hourlyEq = r.salary_type === 'hourly' ? Number(r.hourly_rate) : Number(r.daily_wage) / Number(r.req_hours);
    const base = (r.salary_type === 'hourly' ? Number(r.regular_hours) * Number(r.hourly_rate) : Number(r.day_fraction) * Number(r.daily_wage)) * mult;
    const ot = (!att.overtime_requires_approval || r.overtime_approved) ? Number(r.overtime_hours) : 0;
    g.days += Number(r.day_fraction); g.hours += Number(r.total_hours); g.ot_hours += ot; g.basic += base;
    g.ot_pay += ot * hourlyEq * Number(r.overtime_multiplier || pay.default_overtime_multiplier) * mult;
    if (g.workers) g.workers.add(r.employee_id);
  }
  return [...group.values()].map((g) => ({ ...g, workers: g.workers ? g.workers.size : undefined, days: r2(g.days), hours: r2(g.hours), ot_hours: r2(g.ot_hours), basic: r2(g.basic), ot_pay: r2(g.ot_pay), total: r2(g.basic + g.ot_pay) }))
    .sort((a, b) => b.total - a.total);
}

const sum = (rows, k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
async function sub(f, prefix = '') {
  const parts = [];
  const pn = await projectName(f.project_id);
  if (pn) parts.push('Project: ' + pn);
  return parts.length ? prefix + parts.join(' • ') : '';
}

async function run(type, filters) {
  const def = reports[type];
  if (!def) throw bad('Unknown report type');
  for (const r of def.requires || []) if (!filters[r]) throw bad(`Please select ${r.replace('_id', '').replace('_', ' ')}`);
  return def.run(filters);
}
const catalog = () => Object.entries(reports).map(([key, d]) => ({ key, title: d.title, filters: d.filters }));

module.exports = { run, catalog, absences, projectLabor, attendanceRows };
