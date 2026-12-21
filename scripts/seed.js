#!/usr/bin/env node
/**
 * Loads DEMO data: accounts, workers, projects, 3 weeks of attendance, leave, cash advances,
 * announcements and payroll. Use it to try the system, then remove it with --reset before going live.
 *
 *   npm run db:seed            # add demo data (skips if employees already exist)
 *   npm run db:seed -- --reset # DELETE ALL company data + login accounts, then add demo data
 *   npm run db:seed -- --wipe  # DELETE ALL company data + login accounts (no demo data)
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env.local') });
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../server/lib/db');
const T = require('../server/lib/time');
const settingsLib = require('../server/lib/settings');
const { admin, usernameToEmail, EMAIL_DOMAIN } = require('../server/lib/supabase');
const codes = require('../server/services/codes');
const att = require('../server/services/attendance');
const payroll = require('../server/services/payroll');

const RESET = process.argv.includes('--reset') || process.argv.includes('--wipe');
const WIPE_ONLY = process.argv.includes('--wipe');

// deterministic pseudo-random so the demo looks the same every time
let seed = 42;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

async function wipe() {
  // every BuildForce login (also ones left over without a profile)
  const profiles = await db.many(`SELECT id FROM profiles UNION SELECT id FROM auth.users WHERE email LIKE $1`, ['%@' + EMAIL_DOMAIN()]);
  for (const p of profiles) await admin().auth.admin.deleteUser(p.id).catch(() => {});
  await db.query(`TRUNCATE profiles, payroll_adjustments, cash_advance_payments, payroll_items, payroll, cash_advances, leave_requests, scan_logs,
    attendance, project_assignments, announcements, activity_logs, holidays, app_versions, company_settings, projects, employees RESTART IDENTITY CASCADE`);
  await db.query(`SELECT setval('employee_code_seq', 1, false), setval('project_code_seq', 1, false)`);
  console.log('✔ All company data and login accounts deleted');
}

async function user(username, password, full_name, role, employee_id = null) {
  const { data, error } = await admin().auth.admin.createUser({ email: usernameToEmail(username), password, email_confirm: true, user_metadata: { username, full_name } });
  if (error) throw new Error(`${username}: ${error.message}`);
  return db.one(`INSERT INTO profiles (id, username, full_name, role, employee_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [data.user.id, username, full_name, role, employee_id]);
}

(async () => {
  if (RESET) await wipe();
  if (WIPE_ONLY) { await db.getPool().end(); return; }
  const existing = await db.one('SELECT COUNT(*)::int n FROM employees');
  if (existing.n > 0) { console.log('Employees already exist — skipping demo data. Use --reset to start over.'); await db.getPool().end(); return; }

  await settingsLib.set('company', {
    name: 'Dela Cruz Builders & Construction', address: 'Lot 5 Blk 2, Mabini St., Brgy. San Isidro, Antipolo City, Rizal',
    contact_number: '0917 555 0123', email: 'office@delacruzbuilders.ph', registration: 'DTI Reg. No. 1234567 • PCAB License No. 45678', tin: '123-456-789-000',
  });
  const owner = await user('owner', 'Owner@12345', 'Roberto Dela Cruz', 'super_admin');
  const adminUser = await user('admin', 'Admin@12345', 'Maria Santos', 'admin');
  const req = { user: { id: adminUser.id, full_name: adminUser.full_name, username: 'admin', role: 'admin' }, headers: {}, socket: {} };

  const pos = Object.fromEntries((await db.many('SELECT id, name FROM positions')).map((p) => [p.name, p.id]));
  const sched = (await db.many('SELECT id, name FROM work_schedules')).reduce((m, s) => ({ ...m, [s.name]: s.id }), {});

  const projects = [];
  for (const p of [
    ['Two-Storey Residence – Reyes Family', 'Mr. & Mrs. Antonio Reyes', 'Blk 7 Lot 12, Greenwoods Subd., Taytay, Rizal', 'ongoing', '2026-09-01', '2027-03-31', 'Construction of a 180 sqm two-storey reinforced concrete residence.'],
    ['Warehouse Extension – JMC Trading', 'JMC Trading Corp.', 'Km 23 Ortigas Ave. Ext., Cainta, Rizal', 'ongoing', '2026-10-15', '2027-02-28', 'Steel-frame warehouse extension, 400 sqm, with concrete slab.'],
    ['Barangay Multi-Purpose Hall', 'Barangay San Roque', 'San Roque, Antipolo City', 'planning', '2027-01-15', '2027-06-30', 'Covered court and multi-purpose hall renovation.'],
  ]) {
    const { n } = await db.one(`SELECT nextval('project_code_seq')::int AS n`);
    projects.push(await db.one(`INSERT INTO projects (project_code, name, client_name, location, status, start_date, expected_end_date, description) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [`PRJ-${String(n).padStart(3, '0')}`, ...p]));
  }

  const workers = [
    ['Juan', 'Santos', 'Dela Cruz', 'male', '1988-04-12', 'Carpenter', 'regular', 'daily', 750, 0, 0, 'juan'],
    ['Pedro', 'Garcia', 'Santos', 'male', '1990-08-03', 'Mason', 'regular', 'daily', 720, 0, 1, 'pedro'],
    ['Ramon', 'Lopez', 'Bautista', 'male', '1985-01-20', 'Foreman', 'regular', 'daily', 950, 0, 0, 'ramon'],
    ['Jose', null, 'Mendoza', 'male', '1995-11-30', 'Electrician', 'project_based', 'daily', 800, 0, 1, 'jose'],
    ['Antonio', 'Cruz', 'Villanueva', 'male', '1992-06-15', 'Welder', 'project_based', 'daily', 780, 0, 1, null],
    ['Mark', null, 'Aquino', 'male', '2000-02-09', 'Helper', 'temporary', 'daily', 610, 0, 0, null],
    ['Ricardo', 'Diaz', 'Ramos', 'male', '1983-09-25', 'Heavy Equipment Operator', 'contractual', 'hourly', 0, 120, 1, null],
    ['Ana', 'Reyes', 'Castillo', 'female', '1997-03-18', 'Engineer', 'regular', 'daily', 1500, 0, 0, 'ana'],
    ['Carlo', null, 'Navarro', 'male', '1999-12-01', 'Painter', 'project_based', 'daily', 680, 0, 1, null],
    ['Elmer', 'Torres', 'Flores', 'male', '1987-07-07', 'Plumber', 'project_based', 'daily', 740, 0, 0, null],
  ];
  const emps = [];
  for (const [i, w] of workers.entries()) {
    const { n } = await db.one(`SELECT nextval('employee_code_seq')::int AS n`);
    const e = await db.one(
      `INSERT INTO employees (employee_code, scan_code, first_name, middle_name, last_name, gender, birthday, position_id, employment_type, salary_type, daily_wage, hourly_rate,
         date_hired, status, address, contact_number, emergency_contact_name, emergency_contact_number, schedule_id, allowance_per_day, deduction_per_payroll, deduction_label)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [`CW-${String(n).padStart(4, '0')}`, codes.newScanCode(), w[0], w[1], w[2], w[3], w[4], pos[w[5]], w[6], w[7], w[8], w[9],
        T.addDays(T.today(), -400 + i * 30), `Purok ${i + 1}, Brgy. San Isidro, Antipolo City, Rizal`, `0917${String(1000000 + i * 1234567).slice(0, 7)}`,
        `${['Maria', 'Rosa', 'Linda', 'Grace', 'Joy'][i % 5]} ${w[2]}`, `0918${String(2000000 + i * 7654321).slice(0, 7)}`,
        sched['Day Shift (7AM-4PM)'], i % 3 === 0 ? 50 : 0, i < 4 ? 150 : 0, i < 4 ? 'SSS/PhilHealth/Pag-IBIG' : null]);
    emps.push({ ...e, project: projects[w[10]] });
    await db.query('INSERT INTO project_assignments (project_id, employee_id, start_date, role) VALUES ($1,$2,$3,$4)', [projects[w[10]].id, e.id, projects[w[10]].start_date, w[5]]);
    if (w[11]) await user(w[11], 'Worker@123', `${w[0]} ${w[2]}`, 'worker', e.id);
  }

  // Holidays (Philippines)
  for (const [d, n, t] of [['2026-11-01', "All Saints' Day", 'special'], ['2026-11-30', 'Bonifacio Day', 'regular'], ['2026-12-08', 'Feast of the Immaculate Conception', 'special'],
    ['2026-12-24', 'Christmas Eve', 'special'], ['2026-12-25', 'Christmas Day', 'regular'], ['2026-12-30', 'Rizal Day', 'regular'], ['2026-12-31', 'Last Day of the Year', 'special'],
    ['2027-01-01', "New Year's Day", 'regular']]) {
    await db.query('INSERT INTO holidays (holiday_date, name, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [d, n, t]);
  }

  const settings = await settingsLib.get('attendance');
  const schedule = { time_in: '07:00', time_out: '16:00', break_minutes: 60, grace_minutes: 15, required_hours: 8, rest_days: [0] };
  const today = T.today();
  const start = T.addDays(T.startOfWeek(today), -21);
  const leaveDates = new Set();
  // approved sick leave for Mark (2 days, paid) last week
  const lastWeek = T.addDays(T.startOfWeek(today), -7);
  await db.query(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status, is_paid, reviewed_by, reviewed_at, created_by)
    VALUES ($1,'sick',$2,$3,2,'Fever and flu — medical certificate submitted','approved',TRUE,$4,NOW(),$4)`, [emps[5].id, T.addDays(lastWeek, 1), T.addDays(lastWeek, 2), adminUser.id]);
  leaveDates.add(`${emps[5].id}|${T.addDays(lastWeek, 1)}`); leaveDates.add(`${emps[5].id}|${T.addDays(lastWeek, 2)}`);
  await db.query(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, status, created_by)
    VALUES ($1,'vacation',$2,$3,2,'Attend daughter''s graduation in Batangas','pending',$4)`, [emps[0].id, T.addDays(today, 5), T.addDays(today, 6), adminUser.id]);

  let count = 0;
  for (const d of T.eachDay(start, today)) {
    if (T.weekday(d) === 0) continue; // Sunday rest day
    const hol = await db.one('SELECT type FROM holidays WHERE holiday_date = $1', [d]);
    for (const e of emps) {
      if (leaveDates.has(`${e.id}|${d}`)) continue;
      if (e.project.status === 'planning' && e.project.id === projects[2].id) continue;
      if (hol && rand() < 0.7) continue;                // most workers rest on holidays
      if (rand() < 0.07) continue;                       // absent
      const isToday = d === today;
      let inMin = 6 * 60 + 40 + Math.floor(rand() * 30);  // 6:40 – 7:10
      if (rand() < 0.15) inMin += 15 + Math.floor(rand() * 40); // late
      let outMin = 16 * 60 + Math.floor(rand() * 15);
      if (rand() < 0.2) outMin += 60 + Math.floor(rand() * 150); // overtime
      if (rand() < 0.05) outMin = 11 * 60 + 30;                 // half day
      const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const timeIn = T.toUtc(d, hh(inMin));
      if (timeIn > new Date()) continue;
      let timeOut = T.toUtc(d, hh(outMin));
      if (isToday && (timeOut > new Date() || rand() < 0.6)) timeOut = null; // still working today
      const c = att.compute({ work_date: d, time_in: timeIn, time_out: timeOut }, schedule, settings);
      const otApproved = c.overtime_hours > 0 && d < T.addDays(today, -7);
      const method = ['qr_camera', 'barcode_camera', 'usb_scanner'][Math.floor(rand() * 3)];
      await db.query(
        `INSERT INTO attendance (employee_id, work_date, project_id, time_in, time_out, time_in_method, time_out_method, time_in_device, time_out_device,
           total_hours, regular_hours, overtime_hours, overtime_approved, late_minutes, undertime_minutes, day_fraction, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [e.id, d, e.project.id, timeIn, timeOut, method, timeOut ? method : null, 'Site Phone (Android)', timeOut ? 'Site Phone (Android)' : null,
          c.total_hours, c.regular_hours, c.overtime_hours, otApproved, c.late_minutes, c.undertime_minutes, c.day_fraction, c.status, adminUser.id]);
      await db.query(`INSERT INTO scan_logs (employee_id, scanned_value, result, message, method, device, scanned_by, created_at) VALUES ($1,$2,'time_in',$3,$4,'Site Phone (Android)',$5,$6)`,
        [e.id, e.scan_code, `TIME IN recorded at ${T.fmtTime(timeIn)}`, method, adminUser.id, timeIn]);
      count++;
    }
  }

  // Cash advances
  await db.query(`INSERT INTO cash_advances (employee_id, type, amount, transaction_date, description, deduction_per_payroll, recorded_by) VALUES
    ($1,'cash_advance',3000,$3,'Emergency cash advance — hospital bill',1000,$4),
    ($2,'equipment',1500,$3,'Lost company-issued power drill (50% charge)',500,$4)`, [emps[1].id, emps[5].id, T.addDays(start, 2), adminUser.id]);

  await db.query(`INSERT INTO announcements (title, message, category, priority, is_pinned, created_by) VALUES
    ('Christmas & Rizal Day Holiday Schedule', 'No work on Dec 24-25 and Dec 30-31. Holiday pay rules apply for those who are scheduled to work. Merry Christmas to all!', 'holiday', 'high', TRUE, $1),
    ('Payroll Release Every Saturday', 'Weekly salaries are released every Saturday at 4:00 PM at the site office. Bring your ID card.', 'payroll', 'normal', FALSE, $1),
    ('Safety Reminder: Hard Hats & Harness', 'Hard hats, safety shoes and harnesses are REQUIRED at all times on site. No PPE, no work.', 'emergency', 'high', FALSE, $1)`, [adminUser.id]);
  await db.query(`INSERT INTO announcements (title, message, category, project_id, created_by) VALUES ('Concrete Pouring on Saturday', 'Second floor slab pouring starts 6:00 AM Saturday. All masons and helpers report at 5:30 AM.', 'schedule', $1, $2)`, [projects[0].id, adminUser.id]);

  // Payroll: two weeks ago (approved + paid) and last week (approved, unpaid)
  const w2 = T.addDays(T.startOfWeek(today), -14);
  const p1 = await payroll.generate(req, { period_type: 'weekly', period_start: w2, period_end: T.addDays(w2, 6), pay_date: T.addDays(w2, 5), notes: 'Demo payroll' });
  await payroll.approve(req, p1.payroll.id);
  await payroll.payAll(req, p1.payroll.id, { payment_date: T.addDays(w2, 5), payment_method: 'cash', payment_reference: null, payment_notes: 'Released at site office' });
  const w1 = T.addDays(T.startOfWeek(today), -7);
  const p2 = await payroll.generate(req, { period_type: 'weekly', period_start: w1, period_end: T.addDays(w1, 6), pay_date: T.addDays(w1, 5) });
  const firstItem = await db.one('SELECT id FROM payroll_items WHERE payroll_id = $1 ORDER BY id LIMIT 1', [p2.payroll.id]);
  await payroll.addAdjustment(req, firstItem.id, { type: 'bonus', description: 'Perfect attendance bonus', amount: 300 });
  await payroll.approve(req, p2.payroll.id);

  console.log(`✔ Demo data loaded: ${emps.length} workers, ${projects.length} projects, ${count} attendance records, 2 payrolls`);
  console.log('  Sign in with:  owner / Owner@12345 (Super Admin)   admin / Admin@12345 (Admin)   juan / Worker@123 (Worker)');
  void owner;
  await db.getPool().end();
})().catch(async (e) => { console.error('✖ Seed failed:', e); process.exit(1); });
