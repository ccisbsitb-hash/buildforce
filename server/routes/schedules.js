'use strict';
/** Daily work schedules (shifts). */
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { notFound, bad } = require('../lib/errors');

const SPEC = {
  name: { type: 'string', required: true, max: 80 },
  time_in: { type: 'time', required: true }, time_out: { type: 'time', required: true },
  break_minutes: { type: 'int', min: 0, max: 240, default: 60 }, grace_minutes: { type: 'int', min: 0, max: 120, default: 15 },
  required_hours: { type: 'number', min: 1, max: 24, default: 8 }, rest_days: { type: 'intArray', default: [0] }, is_active: { type: 'bool', default: true },
};
const checkDays = (d) => { if (d.rest_days && d.rest_days.some((x) => x < 0 || x > 6)) throw bad('Rest days must be 0 (Sun) to 6 (Sat)'); };

router.get('/', async (_req, res) => {
  res.json(await db.many(`SELECT s.*, (SELECT COUNT(*)::int FROM employees e WHERE e.schedule_id = s.id AND e.archived_at IS NULL) AS employees FROM work_schedules s ORDER BY s.name`));
});
router.post('/', async (req, res) => {
  const d = validate(req.body, SPEC); checkDays(d);
  const row = await db.one(`INSERT INTO work_schedules (name, time_in, time_out, break_minutes, grace_minutes, required_hours, rest_days, is_active)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [d.name, d.time_in, d.time_out, d.break_minutes, d.grace_minutes, d.required_hours, d.rest_days, d.is_active]);
  await audit.log(req, 'schedule.create', 'work_schedule', row.id, `Created work schedule "${d.name}" ${d.time_in}-${d.time_out}`, { newValues: d });
  res.status(201).json(row);
});
router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, SPEC, { partial: true }); checkDays(d);
  const old = await db.one('SELECT * FROM work_schedules WHERE id = $1', [id]);
  if (!old) throw notFound('Schedule');
  const keys = Object.keys(d);
  if (!keys.length) return res.json(old);
  const row = await db.one(`UPDATE work_schedules SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => d[k])]);
  const df = audit.diff(old, d);
  await audit.log(req, 'schedule.update', 'work_schedule', id, `Updated work schedule "${row.name}": ${df.changed.join(', ')}`, df);
  res.json(row);
});
router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const old = await db.one('SELECT * FROM work_schedules WHERE id = $1', [id]);
  if (!old) throw notFound('Schedule');
  await db.query('DELETE FROM work_schedules WHERE id = $1', [id]); // employees fall back to company default (ON DELETE SET NULL)
  await audit.log(req, 'schedule.delete', 'work_schedule', id, `Deleted work schedule "${old.name}"`);
  res.json({ ok: true });
});
module.exports = router;
