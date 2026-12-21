'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate, idParam } = require('../lib/validate');
const { bad } = require('../lib/errors');
const { withPhotoUrls } = require('../lib/supabase');
const { sendFile } = require('../lib/http');
const svc = require('../services/attendance');
const reports = require('../services/reports');
const pdf = require('../services/pdf');
const excel = require('../services/excel');

// ---------------------------------------------------------------- scanning
router.post('/scan', async (req, res) => {
  const d = validate(req.body, {
    code: { type: 'string', required: true, max: 120 },
    mode: { type: 'enum', values: ['auto', 'time_in', 'time_out'], default: 'auto' },
    method: { type: 'enum', values: ['qr_camera', 'barcode_camera', 'usb_scanner'], default: 'qr_camera' },
    device: { type: 'string', max: 120 },
    project_id: { type: 'int', min: 1 },
  });
  d.device = (d.device || req.headers['x-device-name'] || 'Unknown device').slice(0, 120);
  const result = await svc.scan(req, d);
  res.status(result.ok ? 200 : 422).json(result);
});

// Workers currently timed in (live), and recent scans — used by the scanner screen
router.get('/live', async (_req, res) => {
  const today = T.today();
  const working = await db.many(
    `SELECT a.id, a.time_in, a.work_date, a.late_minutes, e.id AS employee_id, e.employee_code, e.first_name, e.last_name, e.photo_path, p.name AS position_name, pr.name AS project_name
       FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN positions p ON p.id = e.position_id LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE a.time_out IS NULL AND a.work_date >= $1 ORDER BY a.time_in`, [T.addDays(today, -1)]);
  const scans = await db.many(
    `SELECT s.id, s.result, s.message, s.method, s.device, s.created_at, e.employee_code, e.first_name, e.last_name
       FROM scan_logs s LEFT JOIN employees e ON e.id = s.employee_id ORDER BY s.created_at DESC LIMIT 15`);
  const done = await db.one(`SELECT COUNT(*)::int n FROM attendance WHERE work_date = $1 AND time_out IS NOT NULL`, [today]);
  await withPhotoUrls(working);
  res.json({ working, scans, completed_today: done.n });
});

router.get('/scan-logs', async (req, res) => {
  const d = validate(req.query, { date: { type: 'date' }, result: { type: 'enum', values: ['time_in', 'time_out', 'rejected'] } });
  const date = d.date || T.today();
  const params = [T.toUtc(date, '00:00'), T.toUtc(T.addDays(date, 1), '00:00')];
  let where = 's.created_at >= $1 AND s.created_at < $2';
  if (d.result) { params.push(d.result); where += ` AND s.result = $${params.length}`; }
  res.json(await db.many(
    `SELECT s.*, e.employee_code, e.first_name, e.last_name, pf.full_name AS scanned_by_name FROM scan_logs s
       LEFT JOIN employees e ON e.id = s.employee_id LEFT JOIN profiles pf ON pf.id = s.scanned_by WHERE ${where} ORDER BY s.created_at DESC LIMIT 500`, params));
});

// ---------------------------------------------------------------- lists
function filters(q) {
  return validate(q, {
    date: { type: 'date' }, from: { type: 'date' }, to: { type: 'date' }, project_id: { type: 'int' }, employee_id: { type: 'int' },
    status: { type: 'string', max: 20 }, search: { type: 'string', max: 80 }, include_absent: { type: 'bool' },
  });
}

async function list(f) {
  const from = f.from || f.date || T.today();
  const to = f.to || f.date || from;
  if (to < from) throw bad('"To" date must be on or after "From" date');
  if (T.eachDay(from, to).length > 93) throw bad('Please choose a range of at most 3 months');
  const params = [from, to];
  const where = ['a.work_date BETWEEN $1 AND $2'];
  if (f.project_id) { params.push(f.project_id); where.push(`a.project_id = $${params.length}`); }
  if (f.employee_id) { params.push(f.employee_id); where.push(`a.employee_id = $${params.length}`); }
  if (f.search) { params.push(`%${f.search.toLowerCase()}%`); where.push(`(lower(e.first_name || ' ' || e.last_name) LIKE $${params.length} OR lower(e.employee_code) LIKE $${params.length})`); }
  const rows = await db.many(
    `SELECT a.*, e.employee_code, e.first_name, e.last_name, e.photo_path, p.name AS position_name, pr.name AS project_name,
            u1.full_name AS created_by_name, u2.full_name AS updated_by_name
       FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN positions p ON p.id = e.position_id
       LEFT JOIN projects pr ON pr.id = a.project_id LEFT JOIN profiles u1 ON u1.id = a.created_by LEFT JOIN profiles u2 ON u2.id = a.updated_by
      WHERE ${where.join(' AND ')} ORDER BY a.work_date DESC, a.time_in DESC`, params);
  const today = T.today();
  let out = rows.map((r) => ({ ...r, display_status: svc.displayStatus(r, today) }));
  if (f.include_absent && !f.search) {
    const abs = await reports.absences(from, to, { project_id: f.project_id, employee_id: f.employee_id });
    out = out.concat(abs.map((a) => ({
      id: null, work_date: a.date, employee_id: a.id, employee_code: a.employee_code, first_name: a.name.split(', ')[1] || a.name, last_name: a.name.split(', ')[0],
      position_name: a.position_name, project_name: a.project_name, display_status: 'absent', total_hours: 0, overtime_hours: 0, late_minutes: 0,
    })));
  }
  if (f.status) {
    out = out.filter((r) => (f.status === 'late' ? r.late_minutes > 0 : f.status === 'early_out' ? r.undertime_minutes > 0
      : f.status === 'ot_pending' ? r.overtime_hours > 0 && !r.overtime_approved && r.time_out : r.display_status === f.status));
  }
  return { from, to, rows: out };
}

router.get('/', async (req, res) => {
  const result = await list(filters(req.query));
  await withPhotoUrls(result.rows.filter((r) => r.photo_path));
  res.json(result);
});

router.get('/export', async (req, res) => {
  const f = filters(req.query);
  const format = ['pdf', 'xlsx', 'csv'].includes(req.query.format) ? req.query.format : 'xlsx';
  const { from, to, rows } = await list({ ...f, include_absent: f.include_absent });
  const columns = [
    { key: 'work_date', label: 'Date' }, { key: 'employee_code', label: 'Employee ID' }, { key: 'name', label: 'Worker Name', width: 2 },
    { key: 'position_name', label: 'Position', width: 1.3 }, { key: 'project_name', label: 'Project', width: 1.5 }, { key: 'tin', label: 'Time In' },
    { key: 'tout', label: 'Time Out' }, { key: 'total_hours', label: 'Total Hours' }, { key: 'overtime_hours', label: 'OT Hrs' },
    { key: 'late_minutes', label: 'Late (min)' }, { key: 'status', label: 'Status' },
  ];
  const data = rows.map((r) => ({ ...r, name: `${r.last_name}, ${r.first_name}`, tin: T.fmtTime(r.time_in) || '—', tout: T.fmtTime(r.time_out) || '—', status: pdf.label(r.display_status), project_name: r.project_name || '—', position_name: r.position_name || '—' }))
    .sort((a, b) => (a.work_date === b.work_date ? a.name.localeCompare(b.name) : a.work_date < b.work_date ? -1 : 1));
  const company = await settingsLib.get('company');
  const title = from === to ? `Attendance Sheet — ${T.fmtDate(from)}` : `Attendance — ${T.fmtDate(from)} to ${T.fmtDate(to)}`;
  const totals = { name: `${data.length} record(s)`, total_hours: Math.round(data.reduce((s, r) => s + Number(r.total_hours || 0), 0) * 100) / 100 };
  if (format === 'pdf') return sendFile(res, await pdf.tableReport({ company, title, columns, rows: data, totals, layout: 'landscape' }), 'attendance.pdf', 'application/pdf');
  if (format === 'csv') { const { toCsv } = require('../lib/http'); return sendFile(res, Buffer.from(toCsv(columns, data)), 'attendance.csv', 'text/csv; charset=utf-8'); }
  sendFile(res, await excel.workbook([{ name: 'Attendance', title, columns, rows: data, totals }], company.name), 'attendance.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

// Weekly grid: employees × 7 days
router.get('/weekly', async (req, res) => {
  const f = filters(req.query);
  const start = T.startOfWeek(f.date || T.today());
  const days = T.eachDay(start, T.addDays(start, 6));
  const { rows } = await list({ ...f, from: start, to: days[6], include_absent: true, date: null });
  const holidays = await db.many('SELECT holiday_date, name, type FROM holidays WHERE holiday_date BETWEEN $1 AND $2', [start, days[6]]);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.employee_id)) map.set(r.employee_id, { employee_id: r.employee_id, employee_code: r.employee_code, name: `${r.last_name}, ${r.first_name}`, position_name: r.position_name, days: {}, total_hours: 0, paid_days: 0, ot: 0 });
    const m = map.get(r.employee_id);
    m.days[r.work_date] = { id: r.id, status: r.display_status, hours: r.total_hours, late: r.late_minutes, time_in: r.time_in, time_out: r.time_out };
    m.total_hours += Number(r.total_hours || 0); m.paid_days += Number(r.day_fraction || 0); m.ot += Number(r.overtime_hours || 0);
  }
  res.json({ start, days, holidays, rows: [...map.values()].sort((a, b) => a.name.localeCompare(b.name)) });
});

// Monthly summary per worker
router.get('/monthly', async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : T.today().slice(0, 7);
  const r = await reports.run('monthly_attendance', { month, project_id: req.query.project_id || null });
  res.json({ month, ...r });
});

// Calendar: per-day counts (or one worker's status per day)
router.get('/calendar', async (req, res) => {
  const f = validate(req.query, { month: { type: 'string', pattern: /^\d{4}-\d{2}$/ }, employee_id: { type: 'int' }, project_id: { type: 'int' }, status: { type: 'string', max: 20 } });
  const month = f.month || T.today().slice(0, 7);
  const from = `${month}-01`;
  const to = T.addDays(T.addDays(from, 32).slice(0, 8) + '01', -1);
  const holidays = await db.many('SELECT holiday_date, name, type FROM holidays WHERE holiday_date BETWEEN $1 AND $2', [from, to]);
  const att = await settingsLib.get('attendance');
  const { rows } = await list({ from, to, employee_id: f.employee_id, project_id: f.project_id, include_absent: true });
  const leaves = await db.many(
    `SELECT l.*, e.first_name, e.last_name FROM leave_requests l JOIN employees e ON e.id = l.employee_id
      WHERE l.status = 'approved' AND l.start_date <= $2 AND l.end_date >= $1 ${f.employee_id ? 'AND l.employee_id = $3' : ''}`,
    f.employee_id ? [from, to, f.employee_id] : [from, to]);
  let restDays = att.rest_days;
  if (f.employee_id) {
    const s = await db.one('SELECT ws.rest_days FROM employees e LEFT JOIN work_schedules ws ON ws.id = e.schedule_id WHERE e.id = $1', [f.employee_id]);
    if (s && s.rest_days) restDays = s.rest_days;
  }
  const days = {};
  for (const d of T.eachDay(from, to)) days[d] = { present: 0, late: 0, absent: 0, working: 0, incomplete: 0, half_day: 0, on_leave: 0, records: [] };
  for (const r of rows) {
    const day = days[r.work_date]; if (!day) continue;
    const st = r.display_status;
    if (f.status && !(f.status === 'late' ? r.late_minutes > 0 : st === f.status)) continue;
    if (st === 'absent') day.absent++;
    else { day.present++; if (r.late_minutes > 0) day.late++; if (st === 'working') day.working++; if (st === 'incomplete') day.incomplete++; if (st === 'half_day') day.half_day++; }
    day.records.push({ id: r.id, employee_id: r.employee_id, name: `${r.last_name}, ${r.first_name}`, status: st, time_in: r.time_in, time_out: r.time_out, hours: r.total_hours, late: r.late_minutes });
  }
  for (const l of leaves) {
    for (const d of T.eachDay(l.start_date < from ? from : l.start_date, l.end_date > to ? to : l.end_date)) {
      days[d].on_leave++;
      if (!f.status || f.status === 'on_leave') days[d].records.push({ employee_id: l.employee_id, name: `${l.last_name}, ${l.first_name}`, status: 'on_leave', leave_type: l.leave_type });
    }
  }
  res.json({ month, from, to, rest_days: restDays, holidays, days });
});

// ---------------------------------------------------------------- changes
const REASON = { type: 'string', required: true, min: 3, max: 255, label: 'reason' };

router.post('/manual', async (req, res) => {
  const d = validate(req.body, {
    employee_id: { type: 'int', required: true, min: 1 }, work_date: { type: 'date', required: true },
    time_in: { type: 'time', required: true }, time_out: { type: 'time' }, time_out_date: { type: 'date' },
    project_id: { type: 'int', min: 1 }, overtime_approved: { type: 'bool' }, reason: REASON,
  });
  if (d.work_date > T.today()) throw bad('Work date cannot be in the future');
  res.status(201).json(await svc.manualEntry(req, d));
});

router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, {
    time_in: { type: 'time' }, time_out: { type: 'time' }, time_out_date: { type: 'date' },
    project_id: { type: 'int', min: 1 }, overtime_approved: { type: 'bool' }, reason: REASON,
  }, { partial: true });
  if (!d.reason) throw bad('A reason is required for every attendance correction');
  if (req.body.time_out === '' || req.body.time_out === null) d.time_out = null;
  res.json(await svc.correct(req, id, d));
});

router.post('/:id/overtime', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { approved: { type: 'bool', required: true }, reason: { type: 'string', max: 255 } });
  res.json(await svc.setOvertimeApproval(req, id, d.approved, d.reason));
});

router.post('/overtime/approve-all', async (req, res) => {
  const d = validate(req.body, { from: { type: 'date', required: true }, to: { type: 'date', required: true } });
  const rows = await db.many(
    `SELECT a.id FROM attendance a WHERE a.work_date BETWEEN $1 AND $2 AND a.overtime_hours > 0 AND NOT a.overtime_approved AND a.time_out IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id WHERE i.employee_id = a.employee_id AND a.work_date BETWEEN i.period_start AND i.period_end AND p.status <> 'draft')`, [d.from, d.to]);
  for (const r of rows) await svc.setOvertimeApproval(req, r.id, true, 'Bulk approval');
  res.json({ approved: rows.length });
});

router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { reason: REASON });
  await svc.remove(req, id, d.reason);
  res.json({ ok: true });
});

router.get('/:id/history', async (req, res) => {
  const id = idParam(req.params.id);
  res.json(await db.many(`SELECT * FROM activity_logs WHERE entity_type = 'attendance' AND entity_id = $1 ORDER BY created_at DESC`, [String(id)]));
});

module.exports = router;
