'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const reports = require('../services/reports');
const { withPhotoUrls } = require('../lib/supabase');
const { displayStatus } = require('../services/attendance');

router.get('/', async (_req, res) => {
  const today = T.today();
  const [totals, todayAtt, onLeave, assigned, weekly, payrolls, recent, pendingLeaves, pendingOt, openPrev, projects] = await Promise.all([
    db.one(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'active')::int AS active FROM employees WHERE archived_at IS NULL`),
    db.one(`SELECT COUNT(*)::int AS present, COUNT(*) FILTER (WHERE time_out IS NULL)::int AS working, COUNT(*) FILTER (WHERE time_out IS NOT NULL)::int AS timed_out,
                   COUNT(*) FILTER (WHERE late_minutes > 0)::int AS late, COUNT(*) FILTER (WHERE undertime_minutes > 0)::int AS early_out,
                   COALESCE(SUM(total_hours),0) AS hours FROM attendance WHERE work_date = $1`, [today]),
    db.one(`SELECT COUNT(DISTINCT employee_id)::int AS n FROM leave_requests WHERE status = 'approved' AND $1 BETWEEN start_date AND end_date`, [today]),
    db.one(`SELECT COUNT(*)::int AS n FROM project_assignments a JOIN employees e ON e.id = a.employee_id WHERE a.is_active AND e.archived_at IS NULL`),
    db.many(`SELECT d::date AS day, COUNT(a.id)::int AS present, COUNT(a.id) FILTER (WHERE a.late_minutes > 0)::int AS late, COALESCE(SUM(a.total_hours),0) AS hours
               FROM generate_series($1::date, $2::date, '1 day') d LEFT JOIN attendance a ON a.work_date = d::date GROUP BY d ORDER BY d`, [T.addDays(today, -13), today]),
    db.many(`SELECT payroll_code, period_start, period_end, status, total_net, total_gross FROM payroll ORDER BY period_end DESC LIMIT 8`),
    db.many(`SELECT s.id, s.result, s.message, s.method, s.device, s.created_at, e.employee_code, e.first_name, e.last_name, e.photo_path
               FROM scan_logs s LEFT JOIN employees e ON e.id = s.employee_id ORDER BY s.created_at DESC LIMIT 10`),
    db.one(`SELECT COUNT(*)::int AS n FROM leave_requests WHERE status = 'pending'`),
    db.one(`SELECT COUNT(*)::int AS n FROM attendance WHERE overtime_hours > 0 AND NOT overtime_approved AND time_out IS NOT NULL`),
    db.one(`SELECT COUNT(*)::int AS n FROM attendance WHERE time_out IS NULL AND work_date < $1`, [today]),
    db.many(`SELECT pr.id, pr.name, pr.status, COUNT(a.id)::int AS workers FROM projects pr LEFT JOIN project_assignments a ON a.project_id = pr.id AND a.is_active
              WHERE pr.status IN ('ongoing','planning','on_hold') GROUP BY pr.id ORDER BY workers DESC, pr.name LIMIT 8`),
  ]);
  // Absent today: a worker counts only after their own shift start + grace period has passed
  const absentToday = (await reports.absences(today, today)).length;
  await withPhotoUrls(recent);
  const live = await db.many(
    `SELECT a.*, e.employee_code, e.first_name, e.last_name, e.photo_path, p.name AS position_name, pr.name AS project_name
       FROM attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN positions p ON p.id = e.position_id LEFT JOIN projects pr ON pr.id = a.project_id
      WHERE a.work_date = $1 ORDER BY a.time_in DESC LIMIT 15`, [today]);
  await withPhotoUrls(live);
  const monthStart = today.slice(0, 8) + '01';
  const monthPay = await db.one(`SELECT COALESCE(SUM(total_net),0) AS net, COALESCE(SUM(total_net) FILTER (WHERE status <> 'paid'),0) AS unpaid FROM payroll WHERE period_end >= $1 AND status <> 'draft'`, [monthStart]);
  const unpaidItems = await db.one(`SELECT COUNT(*)::int AS n, COALESCE(SUM(i.net_pay),0) AS amount FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id WHERE p.status <> 'draft' AND i.payment_status = 'unpaid'`);
  res.json({
    date: today,
    stats: {
      total_workers: totals.total, active_workers: totals.active, present: todayAtt.present, absent: absentToday, working: todayAtt.working,
      timed_out: todayAtt.timed_out, late: todayAtt.late, early_out: todayAtt.early_out, on_leave: onLeave.n, assigned: assigned.n, hours_today: todayAtt.hours,
      pending_leaves: pendingLeaves.n, pending_overtime: pendingOt.n, incomplete_previous: openPrev.n,
      month_payroll_net: monthPay.net, unpaid_salaries: unpaidItems.n, unpaid_amount: unpaidItems.amount,
    },
    weekly, payrolls: payrolls.reverse(), recent_scans: recent, projects,
    live: live.map((r) => ({ ...r, display_status: displayStatus(r, today) })),
  });
});
module.exports = router;
