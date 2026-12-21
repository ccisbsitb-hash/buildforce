'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { notFound } = require('../lib/errors');

router.get('/', async (_req, res) => {
  res.json(await db.many(`SELECT p.*, (SELECT COUNT(*)::int FROM employees e WHERE e.position_id = p.id AND e.archived_at IS NULL) AS employees FROM positions p ORDER BY p.name`));
});
router.post('/', async (req, res) => {
  const d = validate(req.body, { name: { type: 'string', required: true, min: 2, max: 80 } });
  const row = await db.one('INSERT INTO positions (name) VALUES ($1) RETURNING *', [d.name]);
  await audit.log(req, 'position.create', 'position', row.id, `Added job position "${d.name}"`);
  res.status(201).json(row);
});
router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { name: { type: 'string', min: 2, max: 80 }, is_active: { type: 'bool' } }, { partial: true });
  const old = await db.one('SELECT * FROM positions WHERE id = $1', [id]);
  if (!old) throw notFound('Position');
  const row = await db.one('UPDATE positions SET name = COALESCE($2, name), is_active = COALESCE($3, is_active) WHERE id = $1 RETURNING *', [id, d.name ?? null, d.is_active ?? null]);
  await audit.log(req, 'position.update', 'position', id, `Updated job position "${row.name}"`, audit.diff(old, d));
  res.json(row);
});
module.exports = router;
