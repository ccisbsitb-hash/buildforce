'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { notFound } = require('../lib/errors');

router.get('/', async (req, res) => {
  const year = /^\d{4}$/.test(req.query.year || '') ? req.query.year : new Date().getFullYear();
  res.json(await db.many(`SELECT * FROM holidays WHERE EXTRACT(YEAR FROM holiday_date) = $1 ORDER BY holiday_date`, [year]));
});
router.post('/', async (req, res) => {
  const d = validate(req.body, { holiday_date: { type: 'date', required: true }, name: { type: 'string', required: true, max: 120 }, type: { type: 'enum', values: ['regular', 'special'], required: true } });
  const row = await db.one('INSERT INTO holidays (holiday_date, name, type) VALUES ($1,$2,$3) RETURNING *', [d.holiday_date, d.name, d.type]);
  await audit.log(req, 'holiday.create', 'holiday', row.id, `Added ${d.type} holiday "${d.name}" on ${d.holiday_date}`);
  res.status(201).json(row);
});
router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const row = await db.one('DELETE FROM holidays WHERE id = $1 RETURNING *', [id]);
  if (!row) throw notFound('Holiday');
  await audit.log(req, 'holiday.delete', 'holiday', id, `Removed holiday "${row.name}" (${row.holiday_date})`);
  res.json({ ok: true });
});
module.exports = router;
