'use strict';
const router = require('express').Router();
const crypto = require('crypto');
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate, idParam } = require('../lib/validate');
const { bad, notFound, conflict } = require('../lib/errors');
const sb = require('../lib/supabase');
const { sendFile } = require('../lib/http');
const codes = require('../services/codes');
const pdf = require('../services/pdf');
const excel = require('../services/excel');
const reports = require('../services/reports');
const { createAccount } = require('./accounts');

const EMP_SPEC = {
  first_name: { type: 'string', required: true, max: 60 },
  middle_name: { type: 'string', max: 60 },
  last_name: { type: 'string', required: true, max: 60 },
  suffix: { type: 'string', max: 10 },
  gender: { type: 'enum', values: ['male', 'female', 'other'] },
  birthday: { type: 'date' },
  address: { type: 'string', max: 255 },
  contact_number: { type: 'string', max: 30, pattern: /^[0-9+()\-\s]{7,30}$/, patternMsg: 'Contact number is invalid' },
  emergency_contact_name: { type: 'string', max: 120 },
  emergency_contact_number: { type: 'string', max: 30, pattern: /^[0-9+()\-\s]{7,30}$/, patternMsg: 'Emergency contact number is invalid' },
  position_id: { type: 'int', min: 1 },
  employment_type: { type: 'enum', values: ['regular', 'project_based', 'contractual', 'temporary'], required: true },
  date_hired: { type: 'date' },
  status: { type: 'enum', values: ['active', 'inactive', 'on_leave', 'resigned', 'terminated'], required: true },
  schedule_id: { type: 'int', min: 1 },
  salary_type: { type: 'enum', values: ['daily', 'hourly'], required: true },
  daily_wage: { type: 'number', min: 0, max: 100000, emptyAs: 0 },
  hourly_rate: { type: 'number', min: 0, max: 10000, emptyAs: 0 },
  overtime_multiplier: { type: 'number', min: 1, max: 5 },
  allowance_per_day: { type: 'number', min: 0, max: 100000, emptyAs: 0 },
  allowance_per_payroll: { type: 'number', min: 0, max: 1000000, emptyAs: 0 },
  deduction_per_payroll: { type: 'number', min: 0, max: 1000000, emptyAs: 0 },
  deduction_label: { type: 'string', max: 80 },
  notes: { type: 'string', max: 2000 },
};
const COLS = Object.keys(EMP_SPEC);

function checkWage(d) {
  if (d.salary_type === 'daily' && !(d.daily_wage > 0)) throw bad('Daily wage is required for daily-rate workers');
  if (d.salary_type === 'hourly' && !(d.hourly_rate > 0)) throw bad('Hourly rate is required for hourly-rate workers');
  if (d.birthday && d.birthday > T.today()) throw bad('Birthday cannot be in the future');
  if (d.birthday && T.age(d.birthday) < 15) throw bad('Worker must be at least 15 years old');
}

const LIST_SQL = `
  SELECT e.*, p.name AS position_name, pr.id AS project_id, pr.name AS project_name, ws.name AS schedule_name,
         pf.id AS account_id, pf.username AS account_username, pf.is_active AS account_active
    FROM employees e
    LEFT JOIN positions p ON p.id = e.position_id
    LEFT JOIN project_assignments a ON a.employee_id = e.id AND a.is_active
    LEFT JOIN projects pr ON pr.id = a.project_id
    LEFT JOIN work_schedules ws ON ws.id = e.schedule_id
    LEFT JOIN profiles pf ON pf.employee_id = e.id`;

function listFilters(q) {
  const f = validate(q, {
    search: { type: 'string', max: 80 }, status: { type: 'string', max: 20 }, position_id: { type: 'int' },
    project_id: { type: 'int' }, employment_type: { type: 'string', max: 20 }, archived: { type: 'bool' },
  });
  const params = []; const where = [f.archived ? 'e.archived_at IS NOT NULL' : 'e.archived_at IS NULL'];
  if (f.search) { params.push(`%${f.search.toLowerCase()}%`); where.push(`(lower(e.first_name || ' ' || e.last_name) LIKE $${params.length} OR lower(e.employee_code) LIKE $${params.length} OR lower(COALESCE(e.contact_number,'')) LIKE $${params.length})`); }
  if (f.status) { params.push(f.status); where.push(`e.status = $${params.length}`); }
  if (f.position_id) { params.push(f.position_id); where.push(`e.position_id = $${params.length}`); }
  if (f.employment_type) { params.push(f.employment_type); where.push(`e.employment_type = $${params.length}`); }
  if (f.project_id) { params.push(f.project_id); where.push(`a.project_id = $${params.length}`); }
  return { sql: `${LIST_SQL} WHERE ${where.join(' AND ')} ORDER BY e.last_name, e.first_name`, params };
}
const clean = (e) => { const { scan_code, ...rest } = e; return { ...rest, full_name: fullName(e), age: T.age(e.birthday), scan_code }; };
const fullName = (e) => [e.first_name, e.middle_name, e.last_name, e.suffix].filter(Boolean).join(' ');

router.get('/', async (req, res) => {
  const { sql, params } = listFilters(req.query);
  const rows = await db.many(sql, params);
  await sb.withPhotoUrls(rows);
  res.json(rows.map(clean));
});

// Lightweight list for dropdowns
router.get('/options', async (_req, res) => {
  res.json(await db.many(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name, e.status, p.name AS position_name FROM employees e
       LEFT JOIN positions p ON p.id = e.position_id WHERE e.archived_at IS NULL ORDER BY e.last_name, e.first_name`));
});

router.get('/export', async (req, res) => {
  const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
  const report = await reports.run('employee_records', { status: req.query.archived === 'true' ? 'archived' : req.query.status || null, project_id: req.query.project_id || null });
  const company = await settingsLib.get('company');
  if (format === 'pdf') return sendFile(res, await pdf.tableReport({ company, ...report }), 'employees.pdf', 'application/pdf');
  sendFile(res, await excel.workbook([{ name: 'Employees', ...report }], company.name), 'employees.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

router.post('/id-cards', async (req, res) => {
  const d = validate(req.body, { employee_ids: { type: 'intArray', required: true } });
  if (!d.employee_ids.length || d.employee_ids.length > 200) throw bad('Select 1 to 200 employees');
  const rows = await db.many(`${LIST_SQL} WHERE e.id = ANY($1::bigint[]) ORDER BY e.last_name, e.first_name`, [d.employee_ids]);
  const company = await settingsLib.get('company');
  const employees = [];
  const safe = async (what, fn) => { try { return await fn(); } catch (err) { console.error(`[id-cards] ${what}:`, err.message); return null; } };
  for (const e of rows) {
    employees.push({
      ...e, full_name: fullName(e),
      photo: await safe('photo', () => sb.downloadPhoto(e.photo_path)),
      qr: await codes.qrPng(e.scan_code, 240),
      barcode: await safe('barcode', () => codes.barcodePng(e.scan_code, { height: 9, scale: 2 })),
    });
  }
  await audit.log(req, 'employee.print_id', 'employee', null, `Printed ${employees.length} employee ID card(s)`).catch((err) => console.error('[id-cards] log:', err.message));
  const { id_card_style: style } = await settingsLib.get('codes');
  sendFile(res, await pdf.idCards({ company, employees, style }), 'employee-id-cards.pdf', 'application/pdf');
});

async function getOne(id) {
  const e = await db.one(`${LIST_SQL} WHERE e.id = $1`, [id]);
  if (!e) throw notFound('Employee');
  await sb.withPhotoUrls([e]);
  return clean(e);
}

router.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await getOne(id);
  const [assignments, stats, balance] = await Promise.all([
    db.many(`SELECT a.*, pr.name AS project_name, pr.project_code FROM project_assignments a JOIN projects pr ON pr.id = a.project_id WHERE a.employee_id = $1 ORDER BY a.is_active DESC, a.start_date DESC`, [id]),
    db.one(`SELECT COUNT(*)::int AS records, COALESCE(SUM(day_fraction),0) AS days, COALESCE(SUM(total_hours),0) AS hours,
                   COUNT(*) FILTER (WHERE late_minutes > 0)::int AS late FROM attendance WHERE employee_id = $1 AND work_date >= $2`, [id, T.today().slice(0, 8) + '01']),
    db.one(`SELECT COALESCE(SUM(amount - amount_paid),0) AS balance FROM cash_advances WHERE employee_id = $1 AND status IN ('unpaid','partially_paid')`, [id]),
  ]);
  res.json({ ...e, assignments, month_stats: stats, cash_advance_balance: balance.balance });
});

async function nextEmployeeCode(c) {
  const { id_prefix } = await settingsLib.get('codes', c);
  for (;;) {
    const { n } = await c.one(`SELECT nextval('employee_code_seq')::int AS n`);
    const code = `${id_prefix || 'CW'}-${String(n).padStart(4, '0')}`;
    if (!(await c.one('SELECT 1 FROM employees WHERE employee_code = $1', [code]))) return code;
  }
}
async function uniqueScanCode(c) {
  for (;;) { const s = codes.newScanCode(); if (!(await c.one('SELECT 1 FROM employees WHERE scan_code = $1', [s]))) return s; }
}

router.post('/', async (req, res) => {
  const d = validate(req.body, EMP_SPEC);
  checkWage(d);
  const extra = validate(req.body, {
    project_id: { type: 'int', min: 1 }, photo: { type: 'raw' },
    account_username: { type: 'string', max: 40, pattern: /^[a-z0-9._-]{3,40}$/i, patternMsg: 'Username may only use letters, numbers, dot, dash, underscore (3-40)' },
    account_password: { type: 'string', max: 72 },
  });
  const e = await db.tx(async (c) => {
    const code = await nextEmployeeCode(c);
    const scan = await uniqueScanCode(c);
    const cols = ['employee_code', 'scan_code', ...COLS];
    const vals = [code, scan, ...COLS.map((k) => d[k])];
    const row = await c.one(`INSERT INTO employees (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`, vals);
    if (extra.project_id) {
      await c.query('INSERT INTO project_assignments (project_id, employee_id, start_date) VALUES ($1,$2,$3)', [extra.project_id, row.id, d.date_hired && d.date_hired > T.today() ? d.date_hired : T.today()]);
    }
    await audit.log(req, 'employee.create', 'employee', row.id, `Registered ${fullName(row)} (${code})`, { newValues: { ...d, employee_code: code }, conn: c });
    return row;
  });
  const warnings = [];
  if (extra.photo) {
    try { await savePhoto(req, e.id, extra.photo); } catch (err) { warnings.push('Photo was not saved: ' + err.message); }
  }
  if (extra.account_username) {
    try {
      await createAccount(req, { username: extra.account_username, password: extra.account_password, role: 'worker', full_name: fullName(e), employee_id: e.id });
    } catch (err) { warnings.push('Login account was not created: ' + err.message); }
  }
  res.status(201).json({ ...(await getOne(e.id)), warnings });
});

router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, EMP_SPEC, { partial: true });
  const old = await db.one('SELECT * FROM employees WHERE id = $1', [id]);
  if (!old) throw notFound('Employee');
  checkWage({ ...old, ...d });
  const keys = Object.keys(d);
  if (keys.length) {
    await db.tx(async (c) => {
      await c.query(`UPDATE employees SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => d[k])]);
      const df = audit.diff(old, d);
      if (df.changed.length) {
        const wageKeys = ['salary_type', 'daily_wage', 'hourly_rate', 'overtime_multiplier', 'allowance_per_day', 'allowance_per_payroll', 'deduction_per_payroll'];
        const action = df.changed.some((k) => wageKeys.includes(k)) ? 'employee.update_wage' : df.changed.includes('status') ? 'employee.status_change' : 'employee.update';
        await audit.log(req, action, 'employee', id, `Updated ${fullName({ ...old, ...d })} (${old.employee_code}): ${df.changed.join(', ')}`, { oldValues: df.oldValues, newValues: df.newValues, conn: c });
      }
      // deactivate the login of workers who left the company
      if (d.status && ['resigned', 'terminated'].includes(d.status)) await c.query('UPDATE profiles SET is_active = FALSE WHERE employee_id = $1', [id]);
    });
  }
  res.json(await getOne(id));
});

router.post('/:id/archive', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await db.one('SELECT * FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  if (e.archived_at) throw conflict('Employee is already archived');
  const open = await db.one('SELECT 1 FROM attendance WHERE employee_id = $1 AND time_out IS NULL AND work_date = $2', [id, T.today()]);
  if (open) throw conflict('This worker is currently timed in. Record TIME OUT first.');
  await db.tx(async (c) => {
    await c.query(`UPDATE employees SET archived_at = NOW(), status = CASE WHEN status = 'active' THEN 'inactive' ELSE status END WHERE id = $1`, [id]);
    await c.query('UPDATE project_assignments SET is_active = FALSE, end_date = $2 WHERE employee_id = $1 AND is_active', [id, T.today()]);
    await c.query('UPDATE profiles SET is_active = FALSE WHERE employee_id = $1', [id]);
    await audit.log(req, 'employee.archive', 'employee', id, `Archived ${fullName(e)} (${e.employee_code})`, { conn: c });
  });
  res.json({ ok: true });
});

router.post('/:id/restore', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await db.one('UPDATE employees SET archived_at = NULL WHERE id = $1 AND archived_at IS NOT NULL RETURNING *', [id]);
  if (!e) throw notFound('Archived employee');
  await audit.log(req, 'employee.restore', 'employee', id, `Restored ${fullName(e)} (${e.employee_code}) from archive`);
  res.json(await getOne(id));
});

async function savePhoto(req, id, dataUrl) {
  const e = await db.one('SELECT id, photo_path, first_name, last_name FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  const ext = /^data:image\/png/.test(dataUrl) ? 'png' : /^data:image\/webp/.test(dataUrl) ? 'webp' : 'jpg';
  const path = `${id}/${crypto.randomUUID()}.${ext}`;
  await sb.uploadImage(sb.BUCKET_PHOTOS, path, dataUrl);
  await db.query('UPDATE employees SET photo_path = $2 WHERE id = $1', [id, path]);
  await sb.removeFile(sb.BUCKET_PHOTOS, e.photo_path);
  await audit.log(req, 'employee.photo', 'employee', id, `Updated profile picture of ${e.first_name} ${e.last_name}`);
}
router.post('/:id/photo', async (req, res) => {
  const id = idParam(req.params.id);
  if (!req.body || !req.body.photo) throw bad('Photo is required');
  await savePhoto(req, id, req.body.photo);
  res.json(await getOne(id));
});
router.delete('/:id/photo', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await db.one('SELECT photo_path FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  await db.query('UPDATE employees SET photo_path = NULL WHERE id = $1', [id]);
  await sb.removeFile(sb.BUCKET_PHOTOS, e.photo_path);
  res.json({ ok: true });
});

// ----- QR code / barcode -----
async function scanCodeOf(id) {
  const e = await db.one('SELECT employee_code, scan_code FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  return e;
}
router.get('/:id/qr.png', async (req, res) => {
  const e = await scanCodeOf(idParam(req.params.id));
  const buf = await codes.qrPng(e.scan_code, 600);
  if (req.query.download) return sendFile(res, buf, `${e.employee_code}-qr.png`, 'image/png');
  res.setHeader('Content-Type', 'image/png'); res.end(buf);
});
router.get('/:id/barcode.png', async (req, res) => {
  const e = await scanCodeOf(idParam(req.params.id));
  const buf = await codes.barcodePng(e.scan_code);
  if (req.query.download) return sendFile(res, buf, `${e.employee_code}-barcode.png`, 'image/png');
  res.setHeader('Content-Type', 'image/png'); res.end(buf);
});
router.post('/:id/regenerate-code', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { reason: { type: 'string', required: true, min: 3, max: 255 } });
  const e = await db.one('SELECT * FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  const out = await db.tx(async (c) => {
    const scan = await uniqueScanCode(c);
    await c.query('UPDATE employees SET scan_code = $2 WHERE id = $1', [id, scan]);
    await audit.log(req, 'employee.regenerate_code', 'employee', id, `Regenerated QR code/barcode of ${fullName(e)} (${e.employee_code}). Old ID card is no longer valid. Reason: ${d.reason}`, { conn: c });
    return scan;
  });
  res.json({ ok: true, scan_code: out });
});

router.get('/:id/profile.pdf', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await getOne(id);
  const company = await settingsLib.get('company');
  const buf = await pdf.employeeProfile({ company, e, photo: await sb.downloadPhoto(e.photo_path), qr: await codes.qrPng(e.scan_code, 300), barcode: await codes.barcodePng(e.scan_code) });
  sendFile(res, buf, `${e.employee_code}-profile.pdf`, 'application/pdf');
});

// Create a worker login for this employee
router.post('/:id/account', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await db.one('SELECT * FROM employees WHERE id = $1', [id]);
  if (!e) throw notFound('Employee');
  const d = validate(req.body, { username: { type: 'string', required: true }, password: { type: 'string', required: true } });
  const p = await createAccount(req, { username: d.username, password: d.password, role: 'worker', full_name: fullName(e), employee_id: id });
  res.status(201).json(p);
});

router.get('/:id/history', async (req, res) => {
  const id = idParam(req.params.id);
  res.json(await db.many(`SELECT * FROM activity_logs WHERE entity_type = 'employee' AND entity_id = $1 ORDER BY created_at DESC LIMIT 100`, [String(id)]));
});

module.exports = router;
