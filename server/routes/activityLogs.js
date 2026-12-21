'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const { validate } = require('../lib/validate');
const { sendFile } = require('../lib/http');
const excel = require('../services/excel');
const settingsLib = require('../lib/settings');

function query(q) {
  const f = validate(q, { from: { type: 'date' }, to: { type: 'date' }, user_id: { type: 'string', max: 40 }, action: { type: 'string', max: 40 }, entity_type: { type: 'string', max: 30 }, search: { type: 'string', max: 100 }, page: { type: 'int', min: 1, default: 1 } });
  const params = []; const where = ['TRUE'];
  if (f.from) { params.push(T.toUtc(f.from, '00:00')); where.push(`created_at >= $${params.length}`); }
  if (f.to) { params.push(T.toUtc(T.addDays(f.to, 1), '00:00')); where.push(`created_at < $${params.length}`); }
  if (f.user_id && /^[0-9a-f-]{36}$/i.test(f.user_id)) { params.push(f.user_id); where.push(`user_id = $${params.length}`); }
  if (f.action) { params.push(f.action + '%'); where.push(`action LIKE $${params.length}`); }
  if (f.entity_type) { params.push(f.entity_type); where.push(`entity_type = $${params.length}`); }
  if (f.search) { params.push(`%${f.search.toLowerCase()}%`); where.push(`(lower(description) LIKE $${params.length} OR lower(COALESCE(user_name,'')) LIKE $${params.length})`); }
  return { f, params, where: where.join(' AND ') };
}
router.get('/', async (req, res) => {
  const { f, params, where } = query(req.query);
  const size = 50;
  const total = await db.one(`SELECT COUNT(*)::int n FROM activity_logs WHERE ${where}`, params);
  const rows = await db.many(`SELECT * FROM activity_logs WHERE ${where} ORDER BY created_at DESC LIMIT ${size} OFFSET ${(f.page - 1) * size}`, params);
  const users = await db.many('SELECT id, full_name, username FROM profiles ORDER BY full_name');
  res.json({ rows, total: total.n, page: f.page, pages: Math.max(1, Math.ceil(total.n / size)), users });
});
router.get('/export', async (req, res) => {
  const { params, where } = query(req.query);
  const rows = (await db.many(`SELECT * FROM activity_logs WHERE ${where} ORDER BY created_at DESC LIMIT 10000`, params))
    .map((r) => ({ ...r, date: T.local(r.created_at).date, time: T.fmtTime(r.created_at), record: `${r.entity_type}${r.entity_id ? ' #' + r.entity_id : ''}` }));
  const company = await settingsLib.get('company');
  const cols = [{ key: 'date', label: 'Date' }, { key: 'time', label: 'Time' }, { key: 'user_name', label: 'User', width: 1.4 }, { key: 'action', label: 'Action', width: 1.4 }, { key: 'record', label: 'Related Record', width: 1.2 }, { key: 'description', label: 'Description', width: 4 }, { key: 'ip_address', label: 'IP' }];
  sendFile(res, await excel.workbook([{ name: 'Activity Logs', title: 'Activity Logs', columns: cols, rows }], company.name), 'activity-logs.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});
module.exports = router;
