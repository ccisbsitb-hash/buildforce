'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { notFound } = require('../lib/errors');

const SPEC = {
  title: { type: 'string', required: true, min: 2, max: 150 }, message: { type: 'string', required: true, max: 5000 },
  category: { type: 'enum', values: ['schedule', 'assignment', 'company', 'holiday', 'payroll', 'emergency'], required: true },
  priority: { type: 'enum', values: ['normal', 'high'], default: 'normal' }, project_id: { type: 'int', min: 1 },
  is_pinned: { type: 'bool' }, expires_on: { type: 'date' },
};
router.get('/', async (_req, res) => {
  res.json(await db.many(`SELECT a.*, pr.name AS project_name, pf.full_name AS created_by_name FROM announcements a LEFT JOIN projects pr ON pr.id = a.project_id
    LEFT JOIN profiles pf ON pf.id = a.created_by ORDER BY a.is_pinned DESC, a.created_at DESC LIMIT 200`));
});
router.post('/', async (req, res) => {
  const d = validate(req.body, SPEC);
  const row = await db.one(`INSERT INTO announcements (title, message, category, priority, project_id, is_pinned, expires_on, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [d.title, d.message, d.category, d.priority, d.project_id, d.is_pinned, d.expires_on, req.user.id]);
  await audit.log(req, 'announcement.create', 'announcement', row.id, `Published ${d.category} announcement "${d.title}"`);
  res.status(201).json(row);
});
router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, SPEC, { partial: true });
  const keys = Object.keys(d);
  const old = await db.one('SELECT * FROM announcements WHERE id = $1', [id]);
  if (!old) throw notFound('Announcement');
  if (!keys.length) return res.json(old);
  const row = await db.one(`UPDATE announcements SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => d[k])]);
  await audit.log(req, 'announcement.update', 'announcement', id, `Updated announcement "${row.title}"`);
  res.json(row);
});
router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const row = await db.one('DELETE FROM announcements WHERE id = $1 RETURNING *', [id]);
  if (!row) throw notFound('Announcement');
  await audit.log(req, 'announcement.delete', 'announcement', id, `Deleted announcement "${row.title}"`);
  res.json({ ok: true });
});
module.exports = router;
