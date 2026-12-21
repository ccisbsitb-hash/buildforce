'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const settingsLib = require('../lib/settings');
const { validate, idParam } = require('../lib/validate');
const { notFound } = require('../lib/errors');
const { sendFile, toCsv } = require('../lib/http');
const svc = require('../services/payroll');
const reports = require('../services/reports');
const pdf = require('../services/pdf');
const excel = require('../services/excel');

const ITEM_SQL = `
  SELECT i.*, e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, e.deduction_label, pos.name AS position_name, pf.full_name AS paid_by_name
    FROM payroll_items i JOIN employees e ON e.id = i.employee_id LEFT JOIN positions pos ON pos.id = e.position_id
    LEFT JOIN profiles pf ON pf.id = i.paid_by`;

/** Payroll + items (with adjustments) for payslips. Accepts itemId (single) or payrollId. */
async function payslipData(itemId, payrollId) {
  const items = itemId
    ? await db.many(`${ITEM_SQL} WHERE i.id = $1`, [itemId])
    : await db.many(`${ITEM_SQL} WHERE i.payroll_id = $1 ORDER BY e.last_name, e.first_name`, [payrollId]);
  if (!items.length) return null;
  const payroll = await db.one('SELECT p.*, pr.name AS project_name FROM payroll p LEFT JOIN projects pr ON pr.id = p.project_id WHERE p.id = $1', [items[0].payroll_id]);
  const adj = await db.many('SELECT * FROM payroll_adjustments WHERE payroll_item_id = ANY($1::bigint[]) ORDER BY created_at', [items.map((i) => i.id)]);
  for (const it of items) it.adjustments = adj.filter((a) => a.payroll_item_id === it.id);
  return { payroll, items };
}

router.get('/', async (req, res) => {
  const f = validate(req.query, { status: { type: 'string', max: 20 }, year: { type: 'int' } });
  const params = []; const where = ['TRUE'];
  if (f.status) { params.push(f.status); where.push(`p.status = $${params.length}`); }
  if (f.year) { params.push(f.year); where.push(`EXTRACT(YEAR FROM p.period_start) = $${params.length}`); }
  res.json(await db.many(
    `SELECT p.*, pr.name AS project_name, u.full_name AS created_by_name, a.full_name AS approved_by_name,
            (SELECT COUNT(*)::int FROM payroll_items i WHERE i.payroll_id = p.id) AS workers,
            (SELECT COUNT(*)::int FROM payroll_items i WHERE i.payroll_id = p.id AND i.payment_status = 'paid') AS paid_workers
       FROM payroll p LEFT JOIN projects pr ON pr.id = p.project_id LEFT JOIN profiles u ON u.id = p.created_by LEFT JOIN profiles a ON a.id = p.approved_by
      WHERE ${where.join(' AND ')} ORDER BY p.period_start DESC, p.id DESC LIMIT 200`, params));
});

router.get('/suggest', async (req, res) => {
  const pay = await settingsLib.get('payroll');
  const type = ['daily', 'weekly', 'semi_monthly', 'monthly'].includes(req.query.type) ? req.query.type : pay.schedule;
  res.json({ type, ...svc.suggestPeriod(type, /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : T.today()) });
});

// Preview what a payroll would contain (no records saved)
router.post('/preview', async (req, res) => {
  const d = validate(req.body, { period_start: { type: 'date', required: true }, period_end: { type: 'date', required: true }, project_id: { type: 'int' } });
  const rows = await db.many(
    `SELECT e.id, e.employee_code, e.first_name, e.last_name,
            (SELECT p.payroll_code FROM payroll_items i JOIN payroll p ON p.id = i.payroll_id WHERE i.employee_id = e.id AND i.period_start <= $2 AND i.period_end >= $1 LIMIT 1) AS existing_payroll,
            (SELECT COUNT(*)::int FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1 AND $2 AND a.time_out IS NOT NULL) AS completed_days,
            (SELECT COUNT(*)::int FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1 AND $2 AND a.time_out IS NULL) AS incomplete_days,
            (SELECT COUNT(*)::int FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1 AND $2 AND a.overtime_hours > 0 AND NOT a.overtime_approved AND a.time_out IS NOT NULL) AS pending_ot
       FROM employees e WHERE (e.archived_at IS NULL AND e.status IN ('active','on_leave')) OR EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.work_date BETWEEN $1 AND $2)
      ORDER BY e.last_name`, [d.period_start, d.period_end]);
  res.json(rows);
});

router.post('/generate', async (req, res) => {
  const d = validate(req.body, {
    period_type: { type: 'enum', values: ['daily', 'weekly', 'semi_monthly', 'monthly', 'custom'], required: true },
    period_start: { type: 'date', required: true }, period_end: { type: 'date', required: true }, pay_date: { type: 'date' },
    project_id: { type: 'int', min: 1 }, employee_ids: { type: 'intArray' }, notes: { type: 'string', max: 500 },
  });
  res.status(201).json(await svc.generate(req, d));
});

router.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const p = await db.one(
    `SELECT p.*, pr.name AS project_name, u.full_name AS created_by_name, a.full_name AS approved_by_name FROM payroll p
       LEFT JOIN projects pr ON pr.id = p.project_id LEFT JOIN profiles u ON u.id = p.created_by LEFT JOIN profiles a ON a.id = p.approved_by WHERE p.id = $1`, [id]);
  if (!p) throw notFound('Payroll');
  const data = await payslipData(null, id);
  res.json({ ...p, items: data ? data.items : [] });
});

router.post('/:id/recalculate', async (req, res) => { await svc.recalculate(req, idParam(req.params.id)); res.json({ ok: true }); });
router.post('/:id/approve', async (req, res) => { await svc.approve(req, idParam(req.params.id)); res.json({ ok: true }); });
router.post('/:id/revert', async (req, res) => {
  const d = validate(req.body, { reason: { type: 'string', required: true, min: 3, max: 255 } });
  await svc.revertToDraft(req, idParam(req.params.id), d.reason); res.json({ ok: true });
});
const PAY_SPEC = {
  payment_date: { type: 'date', required: true }, payment_method: { type: 'enum', values: ['cash', 'gcash', 'bank_transfer', 'other'], required: true },
  payment_reference: { type: 'string', max: 100 }, payment_notes: { type: 'string', max: 255 },
};
router.post('/:id/pay-all', async (req, res) => {
  const d = validate(req.body, PAY_SPEC);
  res.json({ updated: await svc.payAll(req, idParam(req.params.id), d) });
});
router.delete('/:id', async (req, res) => { await svc.remove(req, idParam(req.params.id)); res.json({ ok: true }); });

router.delete('/items/:itemId', async (req, res) => { await svc.removeItem(req, idParam(req.params.itemId)); res.json({ ok: true }); });
router.post('/items/:itemId/adjustments', async (req, res) => {
  const d = validate(req.body, {
    type: { type: 'enum', values: ['bonus', 'allowance', 'other_earning', 'deduction'], required: true },
    description: { type: 'string', required: true, max: 120 }, amount: { type: 'number', required: true, min: 0.01, max: 1000000 },
  });
  res.status(201).json(await svc.addAdjustment(req, idParam(req.params.itemId), d));
});
router.delete('/adjustments/:adjId', async (req, res) => { await svc.removeAdjustment(req, idParam(req.params.adjId)); res.json({ ok: true }); });
router.post('/items/:itemId/payment', async (req, res) => {
  const status = req.body && req.body.payment_status === 'unpaid' ? 'unpaid' : 'paid';
  const d = status === 'paid' ? validate(req.body, PAY_SPEC) : validate(req.body, { payment_notes: { type: 'string', max: 255 } });
  await svc.setPayment(req, idParam(req.params.itemId), { ...d, payment_status: status });
  res.json({ ok: true });
});

router.get('/items/:itemId/payslip.pdf', async (req, res) => {
  const data = await payslipData(idParam(req.params.itemId));
  if (!data) throw notFound('Payslip');
  const company = await settingsLib.get('company');
  sendFile(res, await pdf.payslips({ company, ...data }), `payslip-${data.payroll.payroll_code}-${data.items[0].employee_code}.pdf`, 'application/pdf');
});
router.get('/:id/payslips.pdf', async (req, res) => {
  const data = await payslipData(null, idParam(req.params.id));
  if (!data) throw notFound('Payroll items');
  const company = await settingsLib.get('company');
  sendFile(res, await pdf.payslips({ company, ...data }), `payslips-${data.payroll.payroll_code}.pdf`, 'application/pdf');
});
router.get('/:id/export', async (req, res) => {
  const id = idParam(req.params.id);
  const format = ['pdf', 'xlsx', 'csv'].includes(req.query.format) ? req.query.format : 'xlsx';
  const report = await reports.run('payroll', { payroll_id: id });
  const company = await settingsLib.get('company');
  const name = report.title.replace(/^Payroll Register — /, 'payroll-');
  if (format === 'pdf') return sendFile(res, await pdf.tableReport({ company, ...report }), `${name}.pdf`, 'application/pdf');
  if (format === 'csv') return sendFile(res, Buffer.from(toCsv(report.columns, report.rows)), `${name}.csv`, 'text/csv; charset=utf-8');
  sendFile(res, await excel.workbook([{ name: 'Payroll', ...report }], company.name), `${name}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

module.exports = router;
module.exports.payslipData = payslipData;
