'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { bad, notFound, conflict } = require('../lib/errors');
const reports = require('../services/reports');
const { leaveDays } = require('./me');

const SQL = `SELECT l.*, e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, pf.full_name AS reviewed_by_name
  FROM leave_requests l JOIN employees e ON e.id = l.employee_id LEFT JOIN profiles pf ON pf.id = l.reviewed_by`;

router.get('/', async (req, res) => {
  const f = validate(req.query, { status: { type: 'string', max: 20 }, employee_id: { type: 'int' }, from: { type: 'date' }, to: { type: 'date' }, leave_type: { type: 'string', max: 20 } });
  const params = []; const where = ['TRUE'];
  if (f.status) { params.push(f.status); where.push(`l.status = $${params.length}`); }
  if (f.employee_id) { params.push(f.employee_id); where.push(`l.employee_id = $${params.length}`); }
  if (f.leave_type) { params.push(f.leave_type); where.push(`l.leave_type = $${params.length}`); }
  if (f.from) { params.push(f.from); where.push(`l.end_date >= $${params.length}`); }
  if (f.to) { params.push(f.to); where.push(`l.start_date <= $${params.length}`); }
  res.json(await db.many(`${SQL} WHERE ${where.join(' AND ')} ORDER BY CASE l.status WHEN 'pending' THEN 0 ELSE 1 END, l.start_date DESC LIMIT 500`, params));
});

// Absent workers for a date (monitoring)
router.get('/absent', async (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : T.today();
  const rows = await reports.absences(date, date);
  const onLeave = await db.many(`${SQL} WHERE l.status = 'approved' AND $1 BETWEEN l.start_date AND l.end_date ORDER BY employee_name`, [date]);
  res.json({ date, absent: rows, on_leave: onLeave });
});

router.post('/', async (req, res) => {
  const d = validate(req.body, {
    employee_id: { type: 'int', required: true, min: 1 }, leave_type: { type: 'enum', values: ['sick', 'vacation', 'emergency', 'unpaid'], required: true },
    start_date: { type: 'date', required: true }, end_date: { type: 'date', required: true }, reason: { type: 'string', max: 500 },
    approve: { type: 'bool' }, is_paid: { type: 'bool' }, admin_remarks: { type: 'string', max: 255 },
  });
  const days = leaveDays(d.start_date, d.end_date);
  const e = await db.one('SELECT id, first_name, last_name FROM employees WHERE id = $1', [d.employee_id]);
  if (!e) throw notFound('Employee');
  const overlap = await db.one(`SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved') AND start_date <= $3 AND end_date >= $2`, [d.employee_id, d.start_date, d.end_date]);
  if (overlap) throw conflict('This worker already has a pending or approved leave on those dates');
  const paid = d.leave_type !== 'unpaid' && !!d.is_paid;
  const row = await db.one(
    `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status, is_paid, admin_remarks, reviewed_by, reviewed_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [d.employee_id, d.leave_type, d.start_date, d.end_date, days, d.reason, d.approve ? 'approved' : 'pending', paid, d.admin_remarks,
      d.approve ? req.user.id : null, d.approve ? new Date() : null, req.user.id]);
  await audit.log(req, 'leave.create', 'leave_request', row.id, `Filed ${d.leave_type} leave for ${e.first_name} ${e.last_name} (${d.start_date} to ${d.end_date})${d.approve ? ' — approved' : ''}`);
  res.status(201).json(row);
});

async function review(req, id, status, d) {
  const l = await db.one(`${SQL} WHERE l.id = $1`, [id]);
  if (!l) throw notFound('Leave request');
  if (l.status !== 'pending' && !(l.status === 'approved' && status === 'rejected')) throw conflict(`This request is already ${l.status}`);
  if (status === 'rejected' && l.status === 'approved') {
    const locked = await db.one(`SELECT 1 FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id WHERE i.employee_id = $1 AND p.status <> 'draft' AND i.period_start <= $3 AND i.period_end >= $2`, [l.employee_id, l.start_date, l.end_date]);
    if (locked) throw conflict('These leave dates are already in an approved payroll');
  }
  const paid = status === 'approved' && l.leave_type !== 'unpaid' && !!d.is_paid;
  const row = await db.one(`UPDATE leave_requests SET status = $2, is_paid = $3, admin_remarks = $4, reviewed_by = $5, reviewed_at = NOW() WHERE id = $1 RETURNING *`,
    [id, status, paid, d.admin_remarks || null, req.user.id]);
  await audit.log(req, `leave.${status === 'approved' ? 'approve' : 'reject'}`, 'leave_request', id,
    `${status === 'approved' ? 'Approved' : 'Rejected'} ${l.leave_type} leave of ${l.employee_name} (${l.start_date} to ${l.end_date})${paid ? ', with pay' : ''}${d.admin_remarks ? '. Remarks: ' + d.admin_remarks : ''}`);
  return row;
}
router.post('/:id/approve', async (req, res) => {
  const d = validate(req.body, { is_paid: { type: 'bool' }, admin_remarks: { type: 'string', max: 255 } });
  res.json(await review(req, idParam(req.params.id), 'approved', d));
});
router.post('/:id/reject', async (req, res) => {
  const d = validate(req.body, { admin_remarks: { type: 'string', max: 255 } });
  if (!d.admin_remarks) throw bad('Please add remarks explaining the rejection');
  res.json(await review(req, idParam(req.params.id), 'rejected', d));
});

module.exports = router;
