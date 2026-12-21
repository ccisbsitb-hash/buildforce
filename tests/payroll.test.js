'use strict';
// Unit tests for the payroll formula with an in-memory fake database connection. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeItem, suggestPeriod } = require('../server/services/payroll');
const { DEFAULTS } = require('../server/lib/settings');

function fakeConn({ attendance = [], leaves = [], advances = [] }) {
  return {
    async one() { return null; },
    async many(sql) {
      if (sql.includes('FROM attendance')) return attendance;
      if (sql.includes('FROM leave_requests')) return leaves;
      if (sql.includes('FROM cash_advances')) return advances;
      return [];
    },
  };
}
const day = (date, extra = {}) => ({ work_date: date, day_fraction: 1, regular_hours: 8, overtime_hours: 0, overtime_approved: false, late_minutes: 0, undertime_minutes: 0, ...extra });
const ctx = (over = {}) => ({ att: { ...DEFAULTS.attendance }, pay: { ...DEFAULTS.payroll, ...over }, holidays: {} });
const emp = (over = {}) => ({ id: 1, salary_type: 'daily', daily_wage: 700, hourly_rate: 0, overtime_multiplier: 1.25, allowance_per_day: 0, allowance_per_payroll: 0, deduction_per_payroll: 0, date_hired: '2020-01-01', schedule_id: null, ...over });
// Mon 2026-11-02 .. Sat 2026-11-07 (Sunday rest day)
const period = { start: '2026-11-02', end: '2026-11-07', project_id: null };

test('basic = daily wage × paid days; absences are counted but not deducted again', async () => {
  const c = fakeConn({ attendance: ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((d) => day(d)) });
  const it = await computeItem(c, emp(), period, ctx());
  assert.equal(it.days_worked, 4);
  assert.equal(it.basic_pay, 2800);
  assert.equal(it.absent_days, 2);
  assert.equal(it.total_deductions, 0);
  assert.equal(it.net_pay, 2800);
});

test('half day pays 0.5; only approved overtime is paid', async () => {
  const c = fakeConn({ attendance: [day('2026-11-02', { day_fraction: 0.5, regular_hours: 4 }), day('2026-11-03', { overtime_hours: 2, overtime_approved: true }), day('2026-11-04', { overtime_hours: 3 })] });
  const it = await computeItem(c, emp(), period, ctx());
  assert.equal(it.basic_pay, 1750);            // 2.5 days × 700
  assert.equal(it.overtime_hours, 2);          // unapproved 3h ignored
  assert.equal(it.overtime_pay, 218.75);       // 2h × (700/8) × 1.25
});

test('net = basic + OT + allowances + bonuses − deductions', async () => {
  const c = fakeConn({ attendance: ['2026-11-02', '2026-11-03'].map((d) => day(d)) });
  const it = await computeItem(c, emp({ allowance_per_day: 50, deduction_per_payroll: 100 }), period, ctx(), [
    { type: 'bonus', amount: 300 }, { type: 'deduction', amount: 40 },
  ]);
  assert.equal(it.gross_pay, 1400 + 100 + 300);
  assert.equal(it.total_deductions, 140);
  assert.equal(it.net_pay, 1660);
});

test('regular holiday worked gets the holiday premium', async () => {
  const c = fakeConn({ attendance: [day('2026-11-02')] });
  const x = ctx(); x.holidays = { '2026-11-02': { type: 'regular' }, '2026-11-03': { type: 'special' } };
  const it = await computeItem(c, emp(), period, x);
  assert.equal(it.basic_pay, 700);
  assert.equal(it.holiday_pay, 700); // ×2.0
  assert.equal(it.absent_days, 4);   // the unworked holiday (Nov 3) is not an absence
});

test('approved paid leave adds basic pay; unpaid leave is not an absence', async () => {
  const c = fakeConn({
    attendance: [day('2026-11-02')],
    leaves: [{ start_date: '2026-11-03', end_date: '2026-11-03', is_paid: true }, { start_date: '2026-11-04', end_date: '2026-11-04', is_paid: false }],
  });
  const it = await computeItem(c, emp(), period, ctx());
  assert.equal(it.paid_leave_days, 1);
  assert.equal(it.unpaid_leave_days, 1);
  assert.equal(it.basic_pay, 1400);
  assert.equal(it.absent_days, 3);
});

test('cash advance installment never makes net pay negative', async () => {
  const c = fakeConn({ attendance: [day('2026-11-02')], advances: [{ id: 9, type: 'cash_advance', description: 'CA', amount: 5000, amount_paid: 0, deduction_per_payroll: 2000 }] });
  const it = await computeItem(c, emp({ deduction_per_payroll: 100 }), period, ctx());
  assert.equal(it.gross_pay, 700);
  assert.equal(it.cash_advance_deduction, 600);
  assert.equal(it.net_pay, 0);
});

test('hourly workers are paid by regular hours', async () => {
  const c = fakeConn({ attendance: [day('2026-11-02', { regular_hours: 6.5, day_fraction: 1 })] });
  const it = await computeItem(c, emp({ salary_type: 'hourly', hourly_rate: 100, daily_wage: 0 }), period, ctx());
  assert.equal(it.basic_pay, 650);
});

test('payroll period suggestions', () => {
  assert.deepEqual(suggestPeriod('weekly', '2026-12-17'), { start: '2026-12-14', end: '2026-12-20' });
  assert.deepEqual(suggestPeriod('semi_monthly', '2026-02-20'), { start: '2026-02-16', end: '2026-02-28' });
  assert.deepEqual(suggestPeriod('monthly', '2026-12-17'), { start: '2026-12-01', end: '2026-12-31' });
});
