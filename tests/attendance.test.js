'use strict';
// Unit tests for attendance hour computation (Asia/Manila). Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../server/lib/time');
const { compute, displayStatus } = require('../server/services/attendance');

const sched = { time_in: '07:00', time_out: '16:00', break_minutes: 60, grace_minutes: 15, required_hours: 8 };
const att = { overtime_enabled: true, overtime_min_minutes: 30, half_day_threshold_hours: 5 };
const rec = (date, tin, tout, outDate = date) => ({ work_date: date, time_in: T.toUtc(date, tin).toISOString(), time_out: tout ? T.toUtc(outDate, tout).toISOString() : null });

test('Manila time conversion', () => {
  assert.equal(T.toUtc('2026-12-01', '07:00').toISOString(), '2026-11-30T23:00:00.000Z');
  assert.equal(T.local(new Date('2026-11-30T23:00:00Z')).date, '2026-12-01');
});

test('on-time full day: 8 hours, present, no OT', () => {
  const r = compute(rec('2026-12-01', '06:55', '16:00'), sched, att);
  assert.equal(r.total_hours, 8.08);
  assert.equal(r.regular_hours, 8);
  assert.equal(r.overtime_hours, 0);
  assert.equal(r.late_minutes, 0);
  assert.equal(r.day_fraction, 1);
  assert.equal(r.status, 'present');
});

test('within grace period is not late; after grace is late', () => {
  assert.equal(compute(rec('2026-12-01', '07:15', '16:00'), sched, att).late_minutes, 0);
  const late = compute(rec('2026-12-01', '07:16', '16:00'), sched, att);
  assert.equal(late.late_minutes, 16);
  assert.equal(late.status, 'late');
});

test('overtime only after minimum, counted in 15-minute blocks', () => {
  assert.equal(compute(rec('2026-12-01', '07:00', '16:20'), sched, att).overtime_hours, 0); // 20 min < 30 min minimum
  assert.equal(compute(rec('2026-12-01', '07:00', '17:40'), sched, att).overtime_hours, 1.5); // 100 min -> 6 blocks
  assert.equal(compute(rec('2026-12-01', '07:00', '17:40'), sched, { ...att, overtime_enabled: false }).overtime_hours, 0);
});

test('early out is undertime; short day is half day; under 1 hour is incomplete', () => {
  const early = compute(rec('2026-12-01', '07:00', '15:00'), sched, att);
  assert.equal(early.undertime_minutes, 60);
  assert.equal(early.day_fraction, 1);
  const half = compute(rec('2026-12-01', '07:00', '11:00'), sched, att);
  assert.equal(half.total_hours, 4); // no break deducted below 5 hours
  assert.equal(half.day_fraction, 0.5);
  assert.equal(half.status, 'half_day');
  const tiny = compute(rec('2026-12-01', '07:00', '07:30'), sched, att);
  assert.equal(tiny.day_fraction, 0);
  assert.equal(tiny.status, 'incomplete');
});

test('overnight shift crosses midnight', () => {
  const night = { ...sched, time_in: '18:00', time_out: '03:00' };
  const r = compute(rec('2026-12-01', '18:00', '03:00', '2026-12-02'), night, att);
  assert.equal(r.total_hours, 8);
  assert.equal(r.undertime_minutes, 0);
  assert.equal(r.status, 'present');
});

test('open record: working today, incomplete on later days', () => {
  const r = { work_date: '2026-12-01', time_in: 'x', time_out: null, status: 'working' };
  assert.equal(displayStatus(r, '2026-12-01'), 'working');
  assert.equal(displayStatus(r, '2026-12-02'), 'incomplete');
  assert.equal(compute(rec('2026-12-01', '07:00', null), sched, att).status, 'working');
});
