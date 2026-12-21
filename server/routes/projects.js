'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { bad, notFound, conflict } = require('../lib/errors');
const { withPhotoUrls } = require('../lib/supabase');
const reports = require('../services/reports');
const { displayStatus } = require('../services/attendance');

const SPEC = {
  name: { type: 'string', required: true, min: 2, max: 150 }, client_name: { type: 'string', max: 150 },
  location: { type: 'string', required: true, max: 255 }, description: { type: 'string', max: 3000 },
  start_date: { type: 'date' }, expected_end_date: { type: 'date' },
  status: { type: 'enum', values: ['planning', 'ongoing', 'on_hold', 'completed', 'cancelled'], required: true },
};
const checkDates = (d) => { if (d.start_date && d.expected_end_date && d.expected_end_date < d.start_date) throw bad('Expected completion date must be after the start date'); };

router.get('/', async (req, res) => {
  const f = validate(req.query, { status: { type: 'string', max: 20 }, search: { type: 'string', max: 80 } });
  const params = []; const where = ['TRUE'];
  if (f.status) { params.push(f.status); where.push(`pr.status = $${params.length}`); }
  if (f.search) { params.push(`%${f.search.toLowerCase()}%`); where.push(`(lower(pr.name) LIKE $${params.length} OR lower(COALESCE(pr.client_name,'')) LIKE $${params.length} OR lower(pr.location) LIKE $${params.length} OR lower(pr.project_code) LIKE $${params.length})`); }
  res.json(await db.many(
    `SELECT pr.*, (SELECT COUNT(*)::int FROM project_assignments a WHERE a.project_id = pr.id AND a.is_active) AS workers,
            (SELECT COUNT(*)::int FROM attendance t WHERE t.project_id = pr.id AND t.work_date = $${params.length + 1}) AS present_today
       FROM projects pr WHERE ${where.join(' AND ')} ORDER BY CASE pr.status WHEN 'ongoing' THEN 0 WHEN 'planning' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, pr.name`,
    [...params, T.today()]));
});

router.get('/options', async (_req, res) => {
  res.json(await db.many(`SELECT id, project_code, name, status FROM projects WHERE status NOT IN ('completed','cancelled') ORDER BY name`));
});

router.get('/labor-summary', async (req, res) => {
  const f = validate(req.query, { from: { type: 'date' }, to: { type: 'date' } });
  const to = f.to || T.today(); const from = f.from || to.slice(0, 8) + '01';
  res.json({ from, to, rows: await reports.projectLabor(from, to, null) });
});

router.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const p = await db.one('SELECT * FROM projects WHERE id = $1', [id]);
  if (!p) throw notFound('Project');
  const workers = await db.many(
    `SELECT a.*, e.employee_code, e.first_name, e.last_name, e.photo_path, e.status AS employee_status, e.salary_type, e.daily_wage, e.hourly_rate, pos.name AS position_name
       FROM project_assignments a JOIN employees e ON e.id = a.employee_id LEFT JOIN positions pos ON pos.id = e.position_id
      WHERE a.project_id = $1 ORDER BY a.is_active DESC, e.last_name`, [id]);
  await withPhotoUrls(workers);
  const totals = await db.one(
    `SELECT COUNT(DISTINCT employee_id)::int AS workers_ever, COALESCE(SUM(day_fraction),0) AS man_days, COALESCE(SUM(total_hours),0) AS hours,
            COALESCE(SUM(overtime_hours) FILTER (WHERE overtime_approved),0) AS ot_hours FROM attendance WHERE project_id = $1`, [id]);
  const labor = await reports.projectLabor(p.start_date || '2000-01-01', T.today(), id);
  const byPosition = await db.many(
    `SELECT COALESCE(pos.name, 'Unassigned') AS position, COUNT(*)::int AS n FROM project_assignments a JOIN employees e ON e.id = a.employee_id
       LEFT JOIN positions pos ON pos.id = e.position_id WHERE a.project_id = $1 AND a.is_active GROUP BY 1 ORDER BY n DESC`, [id]);
  res.json({ ...p, workers, totals, labor_cost: labor.reduce((s, r) => s + r.total, 0), labor_by_worker: labor, workforce_by_position: byPosition });
});

router.get('/:id/attendance', async (req, res) => {
  const id = idParam(req.params.id);
  const f = validate(req.query, { from: { type: 'date' }, to: { type: 'date' } });
  const to = f.to || T.today(); const from = f.from || T.addDays(to, -6);
  const rows = await db.many(
    `SELECT a.*, e.employee_code, e.first_name, e.last_name, pos.name AS position_name FROM attendance a JOIN employees e ON e.id = a.employee_id
       LEFT JOIN positions pos ON pos.id = e.position_id WHERE a.project_id = $1 AND a.work_date BETWEEN $2 AND $3 ORDER BY a.work_date DESC, e.last_name`, [id, from, to]);
  const today = T.today();
  res.json({ from, to, rows: rows.map((r) => ({ ...r, display_status: displayStatus(r, today) })) });
});

async function nextCode(c) {
  for (;;) {
    const { n } = await c.one(`SELECT nextval('project_code_seq')::int AS n`);
    const code = `PRJ-${String(n).padStart(3, '0')}`;
    if (!(await c.one('SELECT 1 FROM projects WHERE project_code = $1', [code]))) return code;
  }
}

router.post('/', async (req, res) => {
  const d = validate(req.body, SPEC); checkDates(d);
  const row = await db.tx(async (c) => {
    const code = await nextCode(c);
    const r = await c.one(`INSERT INTO projects (project_code, name, client_name, location, description, start_date, expected_end_date, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [code, d.name, d.client_name, d.location, d.description, d.start_date, d.expected_end_date, d.status]);
    await audit.log(req, 'project.create', 'project', r.id, `Created project ${code} "${d.name}"`, { newValues: d, conn: c });
    return r;
  });
  res.status(201).json(row);
});

router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, SPEC, { partial: true });
  const old = await db.one('SELECT * FROM projects WHERE id = $1', [id]);
  if (!old) throw notFound('Project');
  checkDates({ ...old, ...d });
  const keys = Object.keys(d);
  if (!keys.length) return res.json(old);
  const row = await db.tx(async (c) => {
    const r = await c.one(`UPDATE projects SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => d[k])]);
    if (d.status && ['completed', 'cancelled'].includes(d.status)) {
      await c.query('UPDATE project_assignments SET is_active = FALSE, end_date = $2 WHERE project_id = $1 AND is_active', [id, T.today()]);
    }
    const df = audit.diff(old, d);
    await audit.log(req, 'project.update', 'project', id, `Updated project ${old.project_code}: ${df.changed.join(', ')}`, { ...df, conn: c });
    return r;
  });
  res.json(row);
});

router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const p = await db.one('SELECT * FROM projects WHERE id = $1', [id]);
  if (!p) throw notFound('Project');
  const used = await db.one('SELECT COUNT(*)::int n FROM attendance WHERE project_id = $1', [id]);
  if (used.n > 0) throw conflict('This project has attendance records. Set its status to Completed or Cancelled instead of deleting it.');
  await db.query('DELETE FROM projects WHERE id = $1', [id]);
  await audit.log(req, 'project.delete', 'project', id, `Deleted project ${p.project_code} "${p.name}"`);
  res.json({ ok: true });
});

/** Assign workers. Workers active on another project are transferred (old assignment ends today). */
router.post('/:id/assign', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { employee_ids: { type: 'intArray', required: true }, role: { type: 'string', max: 80 }, start_date: { type: 'date' } });
  if (!d.employee_ids.length) throw bad('Select at least one worker');
  const p = await db.one('SELECT * FROM projects WHERE id = $1', [id]);
  if (!p) throw notFound('Project');
  if (['completed', 'cancelled'].includes(p.status)) throw bad('Cannot assign workers to a completed or cancelled project');
  const start = d.start_date || T.today();
  const result = await db.tx(async (c) => {
    const out = { assigned: 0, transferred: 0, already: 0 };
    for (const empId of d.employee_ids) {
      const e = await c.one('SELECT id, first_name, last_name, archived_at FROM employees WHERE id = $1', [empId]);
      if (!e || e.archived_at) continue;
      const cur = await c.one('SELECT a.*, pr.name AS project_name FROM project_assignments a JOIN projects pr ON pr.id = a.project_id WHERE a.employee_id = $1 AND a.is_active', [empId]);
      if (cur && cur.project_id === id) { out.already++; continue; }
      if (cur) {
        await c.query('UPDATE project_assignments SET is_active = FALSE, end_date = GREATEST(start_date, $2::date) WHERE id = $1', [cur.id, T.addDays(start, -1) < cur.start_date ? cur.start_date : T.addDays(start, -1)]);
        out.transferred++;
      }
      const prev = await c.one('SELECT id FROM project_assignments WHERE project_id = $1 AND employee_id = $2', [id, empId]);
      if (prev) await c.query('UPDATE project_assignments SET is_active = TRUE, start_date = $2, end_date = NULL, role = COALESCE($3, role) WHERE id = $1', [prev.id, start, d.role]);
      else await c.query('INSERT INTO project_assignments (project_id, employee_id, role, start_date) VALUES ($1,$2,$3,$4)', [id, empId, d.role, start]);
      out.assigned++;
      await audit.log(req, cur ? 'project.transfer' : 'project.assign', 'project', id,
        cur ? `Transferred ${e.first_name} ${e.last_name} from "${cur.project_name}" to "${p.name}"` : `Assigned ${e.first_name} ${e.last_name} to "${p.name}"`, { conn: c });
    }
    return out;
  });
  res.json(result);
});

router.post('/assignments/:id/end', async (req, res) => {
  const id = idParam(req.params.id);
  const a = await db.one(
    `UPDATE project_assignments SET is_active = FALSE, end_date = GREATEST(start_date, $2::date) WHERE id = $1 AND is_active
     RETURNING *, (SELECT name FROM projects WHERE id = project_id) AS project_name, (SELECT first_name || ' ' || last_name FROM employees WHERE id = employee_id) AS employee_name`, [id, T.today()]);
  if (!a) throw notFound('Active assignment');
  await audit.log(req, 'project.unassign', 'project', a.project_id, `Removed ${a.employee_name} from "${a.project_name}"`);
  res.json({ ok: true });
});

module.exports = router;
