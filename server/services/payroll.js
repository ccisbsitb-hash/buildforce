'use strict';
/**
 * Payroll computation.
 *
 *   Basic Salary  = Daily Wage × Paid Days Worked            (daily-rate workers; half day = 0.5)
 *                 = Hourly Rate × Regular Hours Worked        (hourly-rate workers)
 *                 + approved paid leave days
 *   Gross Salary  = Basic + Holiday premium + Overtime + Allowances + Bonuses + Other earnings
 *   Net Salary    = Gross − Deductions (standard, late/undertime if enabled, cash advances, manual deductions)
 *
 * Rules that prevent double counting:
 *   - Absences are NOT deducted: daily-rate workers are simply not paid for days not worked.
 *     The absent day count is shown on the payslip for information only.
 *   - Overtime is only paid for attendance whose overtime was approved (when the company requires approval).
 *   - Only completed attendance (with TIME OUT) is paid. Incomplete records must be corrected first.
 *   - A worker can never be in two payrolls with overlapping periods (checked here AND by a DB constraint).
 */
const db = require('../lib/db');
const T = require('../lib/time');
const settingsLib = require('../lib/settings');
const audit = require('../lib/audit');
const { bad, notFound, conflict } = require('../lib/errors');
const { scheduleFor } = require('./attendance');

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function nextCode(c, start) {
  const year = start.slice(0, 4);
  const row = await c.one(`SELECT COUNT(*)::int AS n FROM payroll WHERE payroll_code LIKE $1`, [`PR-${year}-%`]);
  let n = row.n + 1;
  for (;;) {
    const code = `PR-${year}-${String(n).padStart(4, '0')}`;
    if (!(await c.one('SELECT 1 FROM payroll WHERE payroll_code = $1', [code]))) return code;
    n++;
  }
}

/** Compute one worker's payroll item (pure DB reads, no writes). */
async function computeItem(c, emp, period, ctx, adjustments = []) {
  const { att, pay } = ctx;
  const sched = await scheduleFor(emp, att, c);
  const reqHours = Number(sched.required_hours) || 8;
  const params = [emp.id, period.start, period.end];
  let projectFilter = '';
  if (period.project_id) { params.push(period.project_id); projectFilter = ' AND project_id = $4'; }
  const records = await c.many(
    `SELECT * FROM attendance WHERE employee_id = $1 AND work_date BETWEEN $2 AND $3 AND time_out IS NOT NULL${projectFilter} ORDER BY work_date`, params);
  const holidays = ctx.holidays;
  const daily = Number(emp.daily_wage) || 0;
  const hourly = Number(emp.hourly_rate) || 0;
  const hourlyEq = emp.salary_type === 'hourly' ? hourly : daily / reqHours;
  const otMult = Number(emp.overtime_multiplier || pay.default_overtime_multiplier) || 1.25;

  const it = {
    employee_id: emp.id, salary_type: emp.salary_type, daily_wage: daily, hourly_rate: hourly, overtime_multiplier: otMult,
    days_worked: 0, paid_leave_days: 0, unpaid_leave_days: 0, absent_days: 0, holiday_days: 0, regular_hours: 0, overtime_hours: 0,
    late_minutes: 0, undertime_minutes: 0, basic_pay: 0, holiday_pay: 0, overtime_pay: 0, allowances: 0, bonuses: 0, other_earnings: 0,
    standard_deductions: 0, late_undertime_deduction: 0, cash_advance_deduction: 0, cash_advance_breakdown: [], adjustment_deductions: 0,
  };
  const workedDates = new Set();
  for (const rec of records) {
    const frac = Number(rec.day_fraction);
    const h = holidays[rec.work_date];
    const mult = h ? (h.type === 'regular' ? pay.regular_holiday_multiplier : pay.special_holiday_multiplier) : 1;
    const base = emp.salary_type === 'hourly' ? Number(rec.regular_hours) * hourly : frac * daily;
    it.basic_pay += base;
    it.holiday_pay += base * (mult - 1);
    if (h && frac > 0) it.holiday_days += frac;
    const otHours = (!att.overtime_requires_approval || rec.overtime_approved) ? Number(rec.overtime_hours) : 0;
    it.overtime_hours += otHours;
    it.overtime_pay += otHours * hourlyEq * otMult * mult;
    it.days_worked += frac;
    it.regular_hours += Number(rec.regular_hours);
    it.late_minutes += rec.late_minutes;
    it.undertime_minutes += rec.undertime_minutes;
    if (frac > 0) workedDates.add(rec.work_date);
  }

  // Leave days within the period (approved)
  const leaves = await c.many(
    `SELECT * FROM leave_requests WHERE employee_id = $1 AND status = 'approved' AND start_date <= $3 AND end_date >= $2`, params.slice(0, 3));
  const leaveDates = new Set();
  for (const l of leaves) {
    for (const d of T.eachDay(l.start_date > period.start ? l.start_date : period.start, l.end_date < period.end ? l.end_date : period.end)) {
      if (sched.rest_days.includes(T.weekday(d)) || workedDates.has(d) || leaveDates.has(d)) continue;
      leaveDates.add(d);
      if (l.is_paid && pay.pay_approved_paid_leave) {
        it.paid_leave_days += 1;
        it.basic_pay += emp.salary_type === 'hourly' ? reqHours * hourly : daily;
      } else it.unpaid_leave_days += 1;
    }
  }
  // Absences (information only — never deducted)
  if (!period.project_id) {
    const lastDay = period.end < T.today() ? period.end : T.addDays(T.today(), -1);
    for (const d of lastDay >= period.start ? T.eachDay(period.start, lastDay) : []) {
      if (emp.date_hired && d < emp.date_hired) continue;
      if (sched.rest_days.includes(T.weekday(d)) || holidays[d] || workedDates.has(d) || leaveDates.has(d)) continue;
      it.absent_days += 1;
    }
  }

  const earnedDays = it.days_worked + it.paid_leave_days;
  it.allowances = Number(emp.allowance_per_day) * it.days_worked + (earnedDays > 0 ? Number(emp.allowance_per_payroll) : 0);
  for (const a of adjustments) {
    if (a.type === 'bonus') it.bonuses += Number(a.amount);
    else if (a.type === 'allowance') it.allowances += Number(a.amount);
    else if (a.type === 'other_earning') it.other_earnings += Number(a.amount);
    else if (a.type === 'deduction') it.adjustment_deductions += Number(a.amount);
  }
  if (pay.late_deduction_enabled) it.late_undertime_deduction += (it.late_minutes / 60) * hourlyEq;
  if (pay.undertime_deduction_enabled) it.late_undertime_deduction += (it.undertime_minutes / 60) * hourlyEq;
  if (earnedDays > 0) it.standard_deductions = Number(emp.deduction_per_payroll) || 0;

  for (const k of ['basic_pay', 'holiday_pay', 'overtime_pay', 'allowances', 'bonuses', 'other_earnings', 'late_undertime_deduction', 'adjustment_deductions', 'regular_hours', 'overtime_hours']) it[k] = r2(it[k]);
  it.gross_pay = r2(it.basic_pay + it.holiday_pay + it.overtime_pay + it.allowances + it.bonuses + it.other_earnings);

  // Cash advances / loans: installment per payroll, never pushing net pay below zero
  let room = r2(it.gross_pay - it.standard_deductions - it.late_undertime_deduction - it.adjustment_deductions);
  const advances = await c.many(
    `SELECT id, type, description, amount, amount_paid, deduction_per_payroll FROM cash_advances
      WHERE employee_id = $1 AND status IN ('unpaid','partially_paid') AND transaction_date <= $2 ORDER BY transaction_date, id`, [emp.id, period.end]);
  for (const a of advances) {
    if (room <= 0) break;
    const balance = r2(Number(a.amount) - Number(a.amount_paid));
    const take = r2(Math.min(balance, Number(a.deduction_per_payroll), room));
    if (take <= 0) continue;
    it.cash_advance_breakdown.push({ cash_advance_id: a.id, type: a.type, description: a.description, amount: take });
    it.cash_advance_deduction = r2(it.cash_advance_deduction + take);
    room = r2(room - take);
  }
  it.total_deductions = r2(it.standard_deductions + it.late_undertime_deduction + it.cash_advance_deduction + it.adjustment_deductions);
  it.net_pay = r2(it.gross_pay - it.total_deductions);
  it.has_earnings = it.gross_pay > 0 || records.length > 0;
  return it;
}

async function loadContext(c, start, end) {
  const all = await settingsLib.getAll(c);
  const hs = await c.many('SELECT holiday_date, name, type FROM holidays WHERE holiday_date BETWEEN $1 AND $2', [start, end]);
  const holidays = {}; for (const h of hs) holidays[h.holiday_date] = h;
  return { att: all.attendance, pay: all.payroll, holidays };
}

const ITEM_COLS = ['salary_type', 'daily_wage', 'hourly_rate', 'overtime_multiplier', 'days_worked', 'paid_leave_days', 'unpaid_leave_days', 'absent_days',
  'holiday_days', 'regular_hours', 'overtime_hours', 'late_minutes', 'undertime_minutes', 'basic_pay', 'holiday_pay', 'overtime_pay', 'allowances', 'bonuses',
  'other_earnings', 'gross_pay', 'standard_deductions', 'late_undertime_deduction', 'cash_advance_deduction', 'cash_advance_breakdown', 'adjustment_deductions',
  'total_deductions', 'net_pay'];

async function saveItem(c, payrollId, period, it, existingId) {
  const vals = ITEM_COLS.map((k) => (k === 'cash_advance_breakdown' ? JSON.stringify(it[k]) : it[k]));
  if (existingId) {
    const sets = ITEM_COLS.map((k, i) => `${k} = $${i + 2}`).join(', ');
    return c.one(`UPDATE payroll_items SET ${sets} WHERE id = $1 RETURNING *`, [existingId, ...vals]);
  }
  const cols = ['payroll_id', 'employee_id', 'period_start', 'period_end', ...ITEM_COLS];
  const ph = cols.map((_, i) => `$${i + 1}`).join(',');
  return c.one(`INSERT INTO payroll_items (${cols.join(',')}) VALUES (${ph}) RETURNING *`,
    [payrollId, it.employee_id, period.start, period.end, ...vals]);
}

async function refreshTotals(c, payrollId) {
  const t = await c.one(
    `SELECT COALESCE(SUM(gross_pay),0) g, COALESCE(SUM(total_deductions),0) d, COALESCE(SUM(net_pay),0) n,
            COUNT(*)::int cnt, COUNT(*) FILTER (WHERE payment_status = 'paid')::int paid
       FROM payroll_items WHERE payroll_id = $1`, [payrollId]);
  await c.query(
    `UPDATE payroll SET total_gross = $2, total_deductions = $3, total_net = $4,
       status = CASE WHEN status = 'draft' THEN 'draft' WHEN $5 > 0 AND $5 = $6 THEN 'paid' ELSE 'approved' END
     WHERE id = $1`, [payrollId, t.g, t.d, t.n, t.cnt, t.paid]);
}

const EMP_SQL = `SELECT e.*, (e.first_name || ' ' || e.last_name) AS name FROM employees e`;

async function generate(req, data) {
  const period = { start: data.period_start, end: data.period_end, project_id: data.project_id || null };
  if (period.end < period.start) throw bad('Period end must be on or after period start');
  if (T.eachDay(period.start, period.end).length > 62) throw bad('A payroll period cannot be longer than 62 days');
  return db.tx(async (c) => {
    const ctx = await loadContext(c, period.start, period.end);
    let employees;
    if (data.employee_ids && data.employee_ids.length) {
      employees = await c.many(`${EMP_SQL} WHERE e.id = ANY($1::bigint[])`, [data.employee_ids]);
    } else {
      employees = await c.many(
        `${EMP_SQL} WHERE (e.archived_at IS NULL AND e.status IN ('active','on_leave'))
            OR EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1 AND $2)
          ORDER BY e.last_name, e.first_name`, [period.start, period.end]);
    }
    const overlapping = await c.many(
      `SELECT i.employee_id, p.payroll_code FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id
        WHERE i.period_start <= $2 AND i.period_end >= $1`, [period.start, period.end]);
    const taken = new Map(overlapping.map((o) => [o.employee_id, o.payroll_code]));
    const skipped = [];
    const items = [];
    for (const e of employees) {
      if (taken.has(e.id)) { skipped.push({ employee_id: e.id, name: e.name, reason: `Already in payroll ${taken.get(e.id)} for an overlapping period` }); continue; }
      const it = await computeItem(c, e, period, ctx);
      if (!it.has_earnings) { skipped.push({ employee_id: e.id, name: e.name, reason: 'No paid attendance or leave in this period' }); continue; }
      items.push(it);
    }
    if (!items.length) {
      throw bad(skipped.some((s) => s.reason.startsWith('Already'))
        ? 'Payroll was already generated for these workers in this period (duplicate payroll prevented).'
        : 'No worker has completed, paid attendance in this period.', { skipped });
    }
    const code = await nextCode(c, period.start);
    const pr = await c.one(
      `INSERT INTO payroll (payroll_code, period_type, period_start, period_end, pay_date, project_id, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [code, data.period_type, period.start, period.end, data.pay_date || null, period.project_id, data.notes || null, req.user.id]);
    for (const it of items) {
      try { await saveItem(c, pr.id, period, it); } catch (e) {
        if (e.code === '23P01') throw conflict('Duplicate payroll prevented: a worker is already in another payroll for an overlapping period.');
        throw e;
      }
    }
    await refreshTotals(c, pr.id);
    await audit.log(req, 'payroll.generate', 'payroll', pr.id,
      `Generated ${data.period_type.replace('_', '-')} payroll ${code} (${period.start} to ${period.end}) for ${items.length} worker(s)`,
      { newValues: { period_start: period.start, period_end: period.end, workers: items.length }, conn: c });
    return { payroll: await c.one('SELECT * FROM payroll WHERE id = $1', [pr.id]), skipped };
  });
}

async function getPayrollForUpdate(c, id) {
  const p = await c.one('SELECT * FROM payroll WHERE id = $1 FOR UPDATE', [id]);
  if (!p) throw notFound('Payroll');
  return p;
}

/** Recalculate all items of a DRAFT payroll (keeps manual adjustments). */
async function recalculate(req, id) {
  return db.tx(async (c) => {
    const p = await getPayrollForUpdate(c, id);
    if (p.status !== 'draft') throw conflict('Only draft payrolls can be recalculated');
    await recalcItems(c, p);
    await audit.log(req, 'payroll.recalculate', 'payroll', id, `Recalculated payroll ${p.payroll_code}`, { conn: c });
  });
}

async function recalcItems(c, p, onlyItemId) {
  const period = { start: p.period_start, end: p.period_end, project_id: p.project_id };
  const ctx = await loadContext(c, period.start, period.end);
  const items = await c.many(`SELECT id, employee_id FROM payroll_items WHERE payroll_id = $1${onlyItemId ? ' AND id = $2' : ''}`, onlyItemId ? [p.id, onlyItemId] : [p.id]);
  for (const row of items) {
    const emp = await c.one(`${EMP_SQL} WHERE e.id = $1`, [row.employee_id]);
    const adj = await c.many('SELECT type, amount FROM payroll_adjustments WHERE payroll_item_id = $1', [row.id]);
    const it = await computeItem(c, emp, period, ctx, adj);
    if (it.net_pay < 0) throw bad(`Deductions for ${emp.name} are larger than the gross pay. Reduce the deduction.`);
    await saveItem(c, p.id, period, it, row.id);
  }
  await refreshTotals(c, p.id);
}

async function addAdjustment(req, itemId, data) {
  return db.tx(async (c) => {
    const item = await c.one('SELECT i.*, e.first_name, e.last_name FROM payroll_items i JOIN employees e ON e.id = i.employee_id WHERE i.id = $1', [itemId]);
    if (!item) throw notFound('Payroll item');
    const p = await getPayrollForUpdate(c, item.payroll_id);
    if (p.status !== 'draft') throw conflict('Adjustments can only be added while the payroll is a draft');
    const adj = await c.one(
      'INSERT INTO payroll_adjustments (payroll_item_id, type, description, amount, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [itemId, data.type, data.description, data.amount, req.user.id]);
    await recalcItems(c, p, itemId);
    await audit.log(req, 'payroll.adjust', 'payroll_item', itemId,
      `Added ${data.type.replace('_', ' ')} ₱${data.amount.toFixed(2)} (${data.description}) for ${item.first_name} ${item.last_name} in ${p.payroll_code}`,
      { newValues: adj, conn: c });
    return adj;
  });
}

async function removeAdjustment(req, adjId) {
  return db.tx(async (c) => {
    const adj = await c.one(
      `SELECT a.*, i.payroll_id, e.first_name, e.last_name FROM payroll_adjustments a JOIN payroll_items i ON i.id = a.payroll_item_id
         JOIN employees e ON e.id = i.employee_id WHERE a.id = $1`, [adjId]);
    if (!adj) throw notFound('Adjustment');
    const p = await getPayrollForUpdate(c, adj.payroll_id);
    if (p.status !== 'draft') throw conflict('Adjustments can only be removed while the payroll is a draft');
    await c.query('DELETE FROM payroll_adjustments WHERE id = $1', [adjId]);
    await recalcItems(c, p, adj.payroll_item_id);
    await audit.log(req, 'payroll.adjust_remove', 'payroll_item', adj.payroll_item_id,
      `Removed ${adj.type} ₱${Number(adj.amount).toFixed(2)} (${adj.description}) for ${adj.first_name} ${adj.last_name} in ${p.payroll_code}`, { oldValues: adj, conn: c });
  });
}

async function removeItem(req, itemId) {
  return db.tx(async (c) => {
    const item = await c.one('SELECT i.*, e.first_name, e.last_name FROM payroll_items i JOIN employees e ON e.id = i.employee_id WHERE i.id = $1', [itemId]);
    if (!item) throw notFound('Payroll item');
    const p = await getPayrollForUpdate(c, item.payroll_id);
    if (p.status !== 'draft') throw conflict('Workers can only be removed from a draft payroll');
    await c.query('DELETE FROM payroll_items WHERE id = $1', [itemId]);
    await refreshTotals(c, p.id);
    await audit.log(req, 'payroll.remove_worker', 'payroll', p.id, `Removed ${item.first_name} ${item.last_name} from ${p.payroll_code}`, { conn: c });
  });
}

/** Approve: locks the payroll, posts cash-advance deductions to balances. */
async function approve(req, id) {
  return db.tx(async (c) => {
    const p = await getPayrollForUpdate(c, id);
    if (p.status !== 'draft') throw conflict('Payroll is already approved');
    await recalcItems(c, p); // make sure figures (and cash advance balances) are current
    const items = await c.many('SELECT id, cash_advance_breakdown FROM payroll_items WHERE payroll_id = $1', [id]);
    const payDate = p.pay_date || T.today();
    for (const it of items) {
      for (const b of it.cash_advance_breakdown || []) {
        await c.query('INSERT INTO cash_advance_payments (cash_advance_id, payroll_item_id, amount, payment_date, notes, recorded_by) VALUES ($1,$2,$3,$4,$5,$6)',
          [b.cash_advance_id, it.id, b.amount, payDate, `Payroll deduction (${p.payroll_code})`, req.user.id]);
        await syncAdvance(c, b.cash_advance_id);
      }
    }
    await c.query(`UPDATE payroll SET status = 'approved', approved_by = $2, approved_at = NOW() WHERE id = $1`, [id, req.user.id]);
    await refreshTotals(c, id);
    await audit.log(req, 'payroll.approve', 'payroll', id, `Approved payroll ${p.payroll_code} (net ₱${Number(p.total_net).toFixed(2)})`, { conn: c });
  });
}

async function revertToDraft(req, id, reason) {
  return db.tx(async (c) => {
    const p = await getPayrollForUpdate(c, id);
    if (p.status === 'draft') throw conflict('Payroll is already a draft');
    const paid = await c.one(`SELECT COUNT(*)::int n FROM payroll_items WHERE payroll_id = $1 AND payment_status = 'paid'`, [id]);
    if (paid.n > 0) throw conflict('Some salaries are already marked as paid. Mark them unpaid first.');
    const pays = await c.many(
      `DELETE FROM cash_advance_payments WHERE payroll_item_id IN (SELECT id FROM payroll_items WHERE payroll_id = $1) RETURNING cash_advance_id`, [id]);
    for (const ca of new Set(pays.map((x) => x.cash_advance_id))) await syncAdvance(c, ca);
    await c.query(`UPDATE payroll SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = $1`, [id]);
    await audit.log(req, 'payroll.revert', 'payroll', id, `Reverted payroll ${p.payroll_code} to draft. Reason: ${reason}`, { conn: c });
  });
}

async function syncAdvance(c, caId) {
  await c.query(
    `UPDATE cash_advances ca SET amount_paid = LEAST(ca.amount, COALESCE((SELECT SUM(amount) FROM cash_advance_payments WHERE cash_advance_id = ca.id), 0)),
       status = CASE WHEN ca.status = 'cancelled' THEN 'cancelled'
                     WHEN COALESCE((SELECT SUM(amount) FROM cash_advance_payments WHERE cash_advance_id = ca.id), 0) >= ca.amount THEN 'paid'
                     WHEN COALESCE((SELECT SUM(amount) FROM cash_advance_payments WHERE cash_advance_id = ca.id), 0) > 0 THEN 'partially_paid'
                     ELSE 'unpaid' END
     WHERE ca.id = $1`, [caId]);
}

async function setPayment(req, itemId, data) {
  return db.tx(async (c) => {
    const item = await c.one('SELECT i.*, e.first_name, e.last_name FROM payroll_items i JOIN employees e ON e.id = i.employee_id WHERE i.id = $1', [itemId]);
    if (!item) throw notFound('Payroll item');
    const p = await getPayrollForUpdate(c, item.payroll_id);
    if (p.status === 'draft') throw conflict('Approve the payroll before recording salary payments');
    if (data.payment_status === 'paid') {
      await c.query(
        `UPDATE payroll_items SET payment_status = 'paid', payment_date = $2, payment_method = $3, payment_reference = $4, payment_notes = $5, paid_by = $6 WHERE id = $1`,
        [itemId, data.payment_date, data.payment_method, data.payment_reference, data.payment_notes, req.user.id]);
    } else {
      await c.query(
        `UPDATE payroll_items SET payment_status = 'unpaid', payment_date = NULL, payment_method = NULL, payment_reference = NULL, payment_notes = $2, paid_by = NULL WHERE id = $1`,
        [itemId, data.payment_notes]);
    }
    await refreshTotals(c, p.id);
    await audit.log(req, data.payment_status === 'paid' ? 'payroll.pay' : 'payroll.unpay', 'payroll_item', itemId,
      data.payment_status === 'paid'
        ? `Marked salary of ${item.first_name} ${item.last_name} (${p.payroll_code}) as PAID ₱${Number(item.net_pay).toFixed(2)} via ${data.payment_method}${data.payment_reference ? ' ref ' + data.payment_reference : ''}`
        : `Marked salary of ${item.first_name} ${item.last_name} (${p.payroll_code}) as UNPAID`,
      { oldValues: { payment_status: item.payment_status }, newValues: { payment_status: data.payment_status, payment_method: data.payment_method || null }, conn: c });
  });
}

async function payAll(req, id, data) {
  return db.tx(async (c) => {
    const p = await getPayrollForUpdate(c, id);
    if (p.status === 'draft') throw conflict('Approve the payroll before recording salary payments');
    const r = await c.query(
      `UPDATE payroll_items SET payment_status = 'paid', payment_date = $2, payment_method = $3, payment_reference = $4, payment_notes = $5, paid_by = $6
        WHERE payroll_id = $1 AND payment_status = 'unpaid'`,
      [id, data.payment_date, data.payment_method, data.payment_reference, data.payment_notes, req.user.id]);
    await refreshTotals(c, id);
    await audit.log(req, 'payroll.pay_all', 'payroll', id, `Marked ${r.rowCount} unpaid salary record(s) in ${p.payroll_code} as PAID via ${data.payment_method}`, { conn: c });
    return r.rowCount;
  });
}

async function remove(req, id) {
  return db.tx(async (c) => {
    const p = await getPayrollForUpdate(c, id);
    if (p.status !== 'draft') throw conflict('Only draft payrolls can be deleted. Revert it to draft first.');
    await c.query('DELETE FROM payroll WHERE id = $1', [id]);
    await audit.log(req, 'payroll.delete', 'payroll', id, `Deleted draft payroll ${p.payroll_code}`, { oldValues: { period_start: p.period_start, period_end: p.period_end }, conn: c });
  });
}

/** Suggest the current period for a schedule type. */
function suggestPeriod(type, ref = T.today()) {
  const [y, m, d] = ref.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  switch (type) {
    case 'daily': return { start: ref, end: ref };
    case 'weekly': { const s = T.startOfWeek(ref); return { start: s, end: T.addDays(s, 6) }; }
    case 'semi_monthly': return d <= 15 ? { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-15` } : { start: `${y}-${pad(m)}-16`, end: `${y}-${pad(m)}-${pad(lastDay)}` };
    case 'monthly': return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay)}` };
    default: return { start: ref, end: ref };
  }
}

module.exports = { computeItem, generate, recalculate, addAdjustment, removeAdjustment, removeItem, approve, revertToDraft, setPayment, payAll, remove, suggestPeriod, syncAdvance, r2 };
