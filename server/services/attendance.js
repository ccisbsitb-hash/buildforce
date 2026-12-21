'use strict';
/**
 * Attendance rules: scanning (TIME IN / TIME OUT), hour computation, lateness,
 * early departure, overtime, manual entries and corrections.
 */
const db = require('../lib/db');
const T = require('../lib/time');
const settingsLib = require('../lib/settings');
const audit = require('../lib/audit');
const { bad, notFound, conflict } = require('../lib/errors');
const { withPhotoUrls } = require('../lib/supabase');

const METHODS = ['qr_camera', 'barcode_camera', 'usb_scanner', 'manual'];

/** Resolve the schedule that applies to an employee (own schedule or company default). */
async function scheduleFor(employee, att, conn = db) {
  if (employee.schedule_id) {
    const s = await conn.one('SELECT * FROM work_schedules WHERE id = $1 AND is_active', [employee.schedule_id]);
    if (s) return { time_in: s.time_in, time_out: s.time_out, break_minutes: s.break_minutes, grace_minutes: s.grace_minutes, required_hours: Number(s.required_hours), rest_days: s.rest_days, name: s.name };
  }
  return { time_in: att.time_in, time_out: att.time_out, break_minutes: att.break_minutes, grace_minutes: att.grace_minutes, required_hours: att.required_hours, rest_days: att.rest_days, name: 'Company default' };
}

/**
 * Compute hours/lateness/status for a record. Pure function (unit tested).
 *  - break is deducted when the worked span is 5 hours or more
 *  - overtime = hours beyond required hours, counted in 15-minute blocks, only if >= overtime_min_minutes
 *  - half day when worked hours < half_day_threshold_hours; under 1 hour counts as 0 paid day
 */
function compute({ work_date, time_in, time_out }, sched, att) {
  const midnight = T.toUtc(work_date, '00:00').getTime();
  const inMin = (new Date(time_in).getTime() - midnight) / 60000;
  const start = T.hm(sched.time_in);
  let end = T.hm(sched.time_out);
  if (end <= start) end += 1440; // overnight shift
  const lateMinutes = inMin > start + sched.grace_minutes ? Math.round(inMin - start) : 0;
  const r = { late_minutes: lateMinutes, total_hours: 0, regular_hours: 0, overtime_hours: 0, undertime_minutes: 0, day_fraction: 0, status: 'working' };
  if (!time_out) return r;
  const outMin = (new Date(time_out).getTime() - midnight) / 60000;
  const span = Math.max(0, outMin - inMin);
  const worked = span >= 300 ? Math.max(0, span - sched.break_minutes) : span;
  const hours = worked / 60;
  r.total_hours = round2(hours);
  r.regular_hours = round2(Math.min(hours, sched.required_hours));
  const extraMin = (hours - sched.required_hours) * 60;
  if (att.overtime_enabled && extraMin >= att.overtime_min_minutes) r.overtime_hours = Math.floor(extraMin / 15) * 0.25;
  r.undertime_minutes = outMin < end ? Math.round(end - outMin) : 0;
  if (hours < 1) { r.day_fraction = 0; r.status = 'incomplete'; }
  else if (hours < att.half_day_threshold_hours) { r.day_fraction = 0.5; r.status = 'half_day'; }
  else { r.day_fraction = 1; r.status = lateMinutes > 0 ? 'late' : 'present'; }
  return r;
}
const round2 = (n) => Math.round(n * 100) / 100;

/** Status shown in tables (open records from previous days are "incomplete"). */
function displayStatus(row, today = T.today()) {
  if (row.time_in && !row.time_out) return row.work_date < today ? 'incomplete' : 'working';
  return row.status;
}

async function activeProjectId(employeeId, conn = db) {
  const a = await conn.one('SELECT project_id FROM project_assignments WHERE employee_id = $1 AND is_active', [employeeId]);
  return a ? a.project_id : null;
}

function employeeCard(e) {
  return {
    id: e.id, employee_code: e.employee_code, name: fullName(e), position: e.position_name || null,
    photo_url: e.photo_url || null, project: e.project_name || null,
  };
}
const fullName = (e) => [e.first_name, e.middle_name ? e.middle_name[0] + '.' : null, e.last_name, e.suffix].filter(Boolean).join(' ');

/**
 * Process one scan. Returns { ok, action, message, employee, record } or throws.
 * mode: auto | time_in | time_out
 */
async function scan(req, { code, mode, method, device, project_id }) {
  const value = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const att = await settingsLib.get('attendance');
  const logScan = (employeeId, result, message) => db.query(
    'INSERT INTO scan_logs (employee_id, scanned_value, result, message, method, device, scanned_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [employeeId, String(code || '').slice(0, 64), result, message, method, device, req.user.id]).catch(() => {});

  const reject = async (employee, message, reason) => {
    await logScan(employee ? employee.id : null, 'rejected', message);
    return { ok: false, reason, message, employee: employee ? employeeCard(employee) : null };
  };

  if (!value || value.length < 8) return reject(null, 'Invalid QR code or barcode. This code is not registered.', 'invalid_code');

  const emp = await db.one(
    `SELECT e.*, p.name AS position_name, pr.name AS project_name
       FROM employees e LEFT JOIN positions p ON p.id = e.position_id
       LEFT JOIN project_assignments a ON a.employee_id = e.id AND a.is_active
       LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE e.scan_code = $1`, [value]);
  if (!emp) return reject(null, 'Invalid QR code or barcode. This code is not registered.', 'invalid_code');
  await withPhotoUrls([emp]);
  if (emp.archived_at || emp.status !== 'active') {
    return reject(emp, `${fullName(emp)} is ${emp.archived_at ? 'archived' : emp.status.replace('_', ' ')} and cannot record attendance.`, 'inactive');
  }

  const now = new Date();
  const local = T.local(now);
  const sched = await scheduleFor(emp, att);

  const result = await db.tx(async (c) => {
    await c.query('SELECT id FROM employees WHERE id = $1 FOR UPDATE', [emp.id]); // serialize scans of one worker
    const last = await c.one(
      `SELECT GREATEST(time_in, COALESCE(time_out, time_in)) AS last_at FROM attendance
        WHERE employee_id = $1 ORDER BY work_date DESC LIMIT 1`, [emp.id]);
    if (last && last.last_at && (now - new Date(last.last_at)) / 1000 < att.scan_cooldown_seconds) {
      const secs = Math.round((now - new Date(last.last_at)) / 1000);
      return { reject: `Already scanned ${secs} second${secs === 1 ? '' : 's'} ago. Please wait before scanning again.`, reason: 'duplicate_scan' };
    }
    const open = await c.one(
      `SELECT * FROM attendance WHERE employee_id = $1 AND time_out IS NULL AND time_in IS NOT NULL
        AND time_in > NOW() - make_interval(hours => $2) ORDER BY time_in DESC LIMIT 1`, [emp.id, att.max_shift_hours]);
    const todayRec = await c.one('SELECT * FROM attendance WHERE employee_id = $1 AND work_date = $2', [emp.id, local.date]);

    let action;
    if (mode === 'time_in') action = 'time_in';
    else if (mode === 'time_out') action = 'time_out';
    else action = open ? 'time_out' : 'time_in';

    if (action === 'time_in') {
      if (open) return { reject: `${fullName(emp)} is already timed in since ${T.fmtTime(open.time_in)}.`, reason: 'already_timed_in' };
      if (todayRec && todayRec.time_out) return { reject: `${fullName(emp)} already completed today's attendance (timed out at ${T.fmtTime(todayRec.time_out)}).`, reason: 'already_completed' };
      if (todayRec) return { reject: `${fullName(emp)} already has an attendance record today.`, reason: 'duplicate_time_in' };
      const calc = compute({ work_date: local.date, time_in: now, time_out: null }, sched, att);
      const projectId = project_id || (await activeProjectId(emp.id, c));
      const rec = await c.one(
        `INSERT INTO attendance (employee_id, work_date, project_id, time_in, time_in_method, time_in_device, late_minutes, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'working',$8) RETURNING *`,
        [emp.id, local.date, projectId, now, method, device, calc.late_minutes, req.user.id]);
      return { action, rec };
    }
    // TIME OUT
    if (!open) {
      if (todayRec && todayRec.time_out) return { reject: `${fullName(emp)} already timed out today at ${T.fmtTime(todayRec.time_out)}.`, reason: 'duplicate_time_out' };
      return { reject: `${fullName(emp)} has no TIME IN record. TIME OUT is not allowed without TIME IN.`, reason: 'no_time_in' };
    }
    const calc = compute({ work_date: open.work_date, time_in: open.time_in, time_out: now }, sched, att);
    const rec = await c.one(
      `UPDATE attendance SET time_out = $2, time_out_method = $3, time_out_device = $4, total_hours = $5, regular_hours = $6,
              overtime_hours = $7, late_minutes = $8, undertime_minutes = $9, day_fraction = $10, status = $11,
              overtime_approved = CASE WHEN $12 THEN overtime_approved ELSE TRUE END, updated_by = $13
        WHERE id = $1 RETURNING *`,
      [open.id, now, method, device, calc.total_hours, calc.regular_hours, calc.overtime_hours, calc.late_minutes,
        calc.undertime_minutes, calc.day_fraction, calc.status, att.overtime_requires_approval, req.user.id]);
    return { action, rec };
  });

  if (result.reject) return reject(emp, result.reject, result.reason);
  const rec = result.rec;
  let message;
  if (result.action === 'time_in') {
    message = `TIME IN recorded at ${T.fmtTime(rec.time_in)}` + (rec.late_minutes ? ` — LATE by ${rec.late_minutes} min` : '');
  } else {
    message = `TIME OUT recorded at ${T.fmtTime(rec.time_out)} — ${rec.total_hours} hrs worked` +
      (rec.overtime_hours ? ` (${rec.overtime_hours} hrs OT${att.overtime_requires_approval ? ', pending approval' : ''})` : '') +
      (rec.undertime_minutes ? ` — EARLY OUT by ${rec.undertime_minutes} min` : '');
  }
  const leave = await db.one(
    `SELECT leave_type FROM leave_requests WHERE employee_id = $1 AND status = 'approved' AND $2 BETWEEN start_date AND end_date`, [emp.id, local.date]);
  if (leave) message += ` (note: worker has approved ${leave.leave_type} leave today)`;
  await logScan(emp.id, result.action, message);
  return { ok: true, action: result.action, message, employee: employeeCard(emp), record: { ...rec, display_status: displayStatus(rec) }, schedule: sched.name };
}

/** Recompute derived fields for a record after manual entry / correction. */
async function recompute(conn, employeeId, fields) {
  const att = await settingsLib.get('attendance', conn);
  const emp = await conn.one('SELECT id, schedule_id FROM employees WHERE id = $1', [employeeId]);
  const sched = await scheduleFor(emp, att, conn);
  return compute(fields, sched, att);
}

function toInstant(dateStr, timeStr, label) {
  if (!timeStr) return null;
  const d = T.toUtc(dateStr, timeStr);
  if (isNaN(d)) throw bad(`Invalid ${label}`);
  return d;
}

/** Manual entry for emergencies (e.g. broken phone). */
async function manualEntry(req, data) {
  const timeIn = toInstant(data.work_date, data.time_in, 'time in');
  let timeOut = data.time_out ? toInstant(data.time_out_date || data.work_date, data.time_out, 'time out') : null;
  if (timeOut && timeOut <= timeIn) {
    if (!data.time_out_date) timeOut = new Date(timeOut.getTime() + 86400000); // assume overnight
    if (timeOut <= timeIn) throw bad('Time out must be after time in');
  }
  if (timeIn > new Date()) throw bad('Time in cannot be in the future');
  const emp = await db.one('SELECT id, first_name, last_name, archived_at FROM employees WHERE id = $1', [data.employee_id]);
  if (!emp) throw notFound('Employee');
  return db.tx(async (c) => {
    const exists = await c.one('SELECT id FROM attendance WHERE employee_id = $1 AND work_date = $2', [emp.id, data.work_date]);
    if (exists) throw conflict('This worker already has an attendance record on that date. Use "Correct" to change it.');
    await assertNotLocked(emp.id, data.work_date, c);
    const calc = await recompute(c, emp.id, { work_date: data.work_date, time_in: timeIn, time_out: timeOut });
    const projectId = data.project_id || (await activeProjectId(emp.id, c));
    const att = await settingsLib.get('attendance', c);
    const rec = await c.one(
      `INSERT INTO attendance (employee_id, work_date, project_id, time_in, time_out, time_in_method, time_out_method, time_in_device, time_out_device,
         total_hours, regular_hours, overtime_hours, overtime_approved, late_minutes, undertime_minutes, day_fraction, status, is_manual, remarks, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,'manual',$6,'Manual entry',$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,$16,$17,$17) RETURNING *`,
      [emp.id, data.work_date, projectId, timeIn, timeOut, timeOut ? 'manual' : null, timeOut ? 'Manual entry' : null,
        calc.total_hours, calc.regular_hours, calc.overtime_hours, !att.overtime_requires_approval || !!data.overtime_approved,
        calc.late_minutes, calc.undertime_minutes, calc.day_fraction, calc.status, data.reason, req.user.id]);
    await audit.log(req, 'attendance.manual_entry', 'attendance', rec.id,
      `Manual attendance for ${emp.first_name} ${emp.last_name} on ${data.work_date}. Reason: ${data.reason}`, { newValues: pickTimes(rec), conn: c });
    return rec;
  });
}

/** Authorized correction with reason; keeps old & new values in the activity log. */
async function correct(req, id, data) {
  return db.tx(async (c) => {
    const old = await c.one('SELECT a.*, e.first_name, e.last_name FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.id = $1 FOR UPDATE', [id]);
    if (!old) throw notFound('Attendance record');
    await assertNotLocked(old.employee_id, old.work_date, c);
    const curIn = old.time_in ? T.local(old.time_in) : null;
    const curOut = old.time_out ? T.local(old.time_out) : null;
    const tIn = data.time_in !== undefined ? data.time_in : curIn && curIn.time;
    const tOut = data.time_out !== undefined ? data.time_out : curOut && curOut.time;
    const outDate = data.time_out_date || (curOut && data.time_out === undefined ? curOut.date : old.work_date);
    if (!tIn) throw bad('Time in is required');
    const timeIn = toInstant(old.work_date, tIn, 'time in');
    let timeOut = tOut ? toInstant(outDate, tOut, 'time out') : null;
    if (timeOut && timeOut <= timeIn && !data.time_out_date) timeOut = new Date(timeOut.getTime() + 86400000);
    if (timeOut && timeOut <= timeIn) throw bad('Time out must be after time in');
    if (timeOut && timeOut > new Date(Date.now() + 5 * 60000)) throw bad('Time out cannot be in the future');
    const calc = await recompute(c, old.employee_id, { work_date: old.work_date, time_in: timeIn, time_out: timeOut });
    const projectId = data.project_id !== undefined ? data.project_id : old.project_id;
    const otApproved = data.overtime_approved !== undefined ? !!data.overtime_approved : old.overtime_approved;
    const rec = await c.one(
      `UPDATE attendance SET time_in = $2, time_out = $3, project_id = $4, total_hours = $5, regular_hours = $6, overtime_hours = $7,
         late_minutes = $8, undertime_minutes = $9, day_fraction = $10, status = $11, overtime_approved = $12, remarks = $13,
         time_out_method = CASE WHEN $3::timestamptz IS NOT NULL AND time_out IS NULL THEN 'manual' WHEN $3::timestamptz IS NULL THEN NULL ELSE time_out_method END,
         is_manual = TRUE, updated_by = $14
       WHERE id = $1 RETURNING *`,
      [id, timeIn, timeOut, projectId, calc.total_hours, calc.regular_hours, calc.overtime_hours, calc.late_minutes,
        calc.undertime_minutes, calc.day_fraction, calc.status, otApproved, data.reason, req.user.id]);
    const d = audit.diff(pickTimes(old), pickTimes(rec));
    await audit.log(req, 'attendance.correct', 'attendance', id,
      `Corrected attendance of ${old.first_name} ${old.last_name} on ${old.work_date} (${d.changed.join(', ') || 'no field changes'}). Reason: ${data.reason}`,
      { oldValues: d.oldValues, newValues: d.newValues, conn: c });
    return rec;
  });
}

async function setOvertimeApproval(req, id, approved, reason) {
  return db.tx(async (c) => {
    const old = await c.one('SELECT a.*, e.first_name, e.last_name FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.id = $1', [id]);
    if (!old) throw notFound('Attendance record');
    await assertNotLocked(old.employee_id, old.work_date, c);
    const rec = await c.one('UPDATE attendance SET overtime_approved = $2, updated_by = $3 WHERE id = $1 RETURNING *', [id, approved, req.user.id]);
    await audit.log(req, approved ? 'attendance.approve_ot' : 'attendance.reject_ot', 'attendance', id,
      `${approved ? 'Approved' : 'Disapproved'} ${old.overtime_hours} hrs overtime of ${old.first_name} ${old.last_name} on ${old.work_date}${reason ? '. ' + reason : ''}`,
      { oldValues: { overtime_approved: old.overtime_approved }, newValues: { overtime_approved: approved }, conn: c });
    return rec;
  });
}

async function remove(req, id, reason) {
  return db.tx(async (c) => {
    const old = await c.one('SELECT a.*, e.first_name, e.last_name FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.id = $1', [id]);
    if (!old) throw notFound('Attendance record');
    const locked = await c.one(
      `SELECT p.payroll_code FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id
        WHERE i.employee_id = $1 AND $2 BETWEEN i.period_start AND i.period_end AND p.status <> 'draft'`, [old.employee_id, old.work_date]);
    if (locked) throw conflict(`This date is already in approved payroll ${locked.payroll_code}. Revert the payroll to draft first.`);
    await c.query('DELETE FROM attendance WHERE id = $1', [id]);
    await audit.log(req, 'attendance.delete', 'attendance', id, `Deleted attendance of ${old.first_name} ${old.last_name} on ${old.work_date}. Reason: ${reason}`, { oldValues: pickTimes(old), conn: c });
  });
}

function pickTimes(r) {
  return {
    work_date: r.work_date, time_in: r.time_in ? new Date(r.time_in).toISOString() : null, time_out: r.time_out ? new Date(r.time_out).toISOString() : null,
    project_id: r.project_id, total_hours: r.total_hours, overtime_hours: r.overtime_hours, overtime_approved: r.overtime_approved, status: r.status,
  };
}

/** Throws if an approved payroll covers this employee/date (protects paid records). */
async function assertNotLocked(employeeId, date, conn = db) {
  const locked = await conn.one(
    `SELECT p.payroll_code FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id
      WHERE i.employee_id = $1 AND $2 BETWEEN i.period_start AND i.period_end AND p.status <> 'draft'`, [employeeId, date]);
  if (locked) throw conflict(`This date is part of approved payroll ${locked.payroll_code}. Revert that payroll to draft before changing attendance.`);
}

module.exports = { METHODS, compute, displayStatus, scan, manualEntry, correct, remove, setOvertimeApproval, scheduleFor, fullName, assertNotLocked };
