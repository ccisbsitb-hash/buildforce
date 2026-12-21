'use strict';
/** Cash advances, loans, equipment-related and other approved deductions. */
const router = require('express').Router();
const db = require('../lib/db');
const T = require('../lib/time');
const audit = require('../lib/audit');
const { validate, idParam } = require('../lib/validate');
const { bad, notFound, conflict } = require('../lib/errors');
const { syncAdvance } = require('../services/payroll');

const TYPES = ['cash_advance', 'loan', 'equipment', 'salary_deduction', 'other'];
const SQL = `SELECT c.*, (c.amount - c.amount_paid) AS balance, e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, pf.full_name AS recorded_by_name
  FROM cash_advances c JOIN employees e ON e.id = c.employee_id LEFT JOIN profiles pf ON pf.id = c.recorded_by`;

router.get('/', async (req, res) => {
  const f = validate(req.query, { employee_id: { type: 'int' }, status: { type: 'string', max: 20 }, type: { type: 'string', max: 20 }, search: { type: 'string', max: 80 } });
  const params = []; const where = ['TRUE'];
  if (f.employee_id) { params.push(f.employee_id); where.push(`c.employee_id = $${params.length}`); }
  if (f.status === 'open') where.push(`c.status IN ('unpaid','partially_paid')`);
  else if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  if (f.type) { params.push(f.type); where.push(`c.type = $${params.length}`); }
  if (f.search) { params.push(`%${f.search.toLowerCase()}%`); where.push(`(lower(e.first_name || ' ' || e.last_name) LIKE $${params.length} OR lower(c.description) LIKE $${params.length})`); }
  res.json(await db.many(`${SQL} WHERE ${where.join(' AND ')} ORDER BY c.transaction_date DESC, c.id DESC LIMIT 500`, params));
});

router.get('/balances', async (_req, res) => {
  res.json(await db.many(
    `SELECT e.id AS employee_id, e.employee_code, (e.first_name || ' ' || e.last_name) AS employee_name, COUNT(c.id)::int AS open_items,
            SUM(c.amount) AS total_amount, SUM(c.amount_paid) AS total_paid, SUM(c.amount - c.amount_paid) AS balance
       FROM cash_advances c JOIN employees e ON e.id = c.employee_id WHERE c.status IN ('unpaid','partially_paid')
      GROUP BY e.id ORDER BY balance DESC`));
});

router.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const row = await db.one(`${SQL} WHERE c.id = $1`, [id]);
  if (!row) throw notFound('Transaction');
  row.payments = await db.many(
    `SELECT cp.*, p.payroll_code, pf.full_name AS recorded_by_name FROM cash_advance_payments cp LEFT JOIN payroll_items i ON i.id = cp.payroll_item_id
       LEFT JOIN payroll p ON p.id = i.payroll_id LEFT JOIN profiles pf ON pf.id = cp.recorded_by WHERE cp.cash_advance_id = $1 ORDER BY cp.payment_date`, [id]);
  res.json(row);
});

router.post('/', async (req, res) => {
  const d = validate(req.body, {
    employee_id: { type: 'int', required: true, min: 1 }, type: { type: 'enum', values: TYPES, required: true },
    amount: { type: 'number', required: true, min: 1, max: 1000000 }, transaction_date: { type: 'date', required: true },
    description: { type: 'string', required: true, max: 255 }, deduction_per_payroll: { type: 'number', min: 1, max: 1000000 },
  });
  if (d.transaction_date > T.today()) throw bad('Transaction date cannot be in the future');
  d.deduction_per_payroll = Math.min(d.deduction_per_payroll || d.amount, d.amount);
  const e = await db.one('SELECT id, first_name, last_name FROM employees WHERE id = $1', [d.employee_id]);
  if (!e) throw notFound('Employee');
  const row = await db.one(
    `INSERT INTO cash_advances (employee_id, type, amount, transaction_date, description, deduction_per_payroll, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [d.employee_id, d.type, d.amount, d.transaction_date, d.description, d.deduction_per_payroll, req.user.id]);
  await audit.log(req, 'cash_advance.create', 'cash_advance', row.id, `Recorded ${d.type.replace(/_/g, ' ')} ₱${d.amount.toFixed(2)} for ${e.first_name} ${e.last_name}: ${d.description}`, { newValues: d });
  res.status(201).json(row);
});

router.patch('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { description: { type: 'string', max: 255 }, deduction_per_payroll: { type: 'number', min: 1, max: 1000000 } }, { partial: true });
  const old = await db.one('SELECT * FROM cash_advances WHERE id = $1', [id]);
  if (!old) throw notFound('Transaction');
  if (['paid', 'cancelled'].includes(old.status)) throw conflict('Paid or cancelled transactions cannot be edited');
  const row = await db.one('UPDATE cash_advances SET description = COALESCE($2, description), deduction_per_payroll = COALESCE($3, deduction_per_payroll) WHERE id = $1 RETURNING *', [id, d.description ?? null, d.deduction_per_payroll ?? null]);
  await audit.log(req, 'cash_advance.update', 'cash_advance', id, `Updated cash advance/deduction #${id}`, audit.diff(old, d));
  res.json(row);
});

router.post('/:id/cancel', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { reason: { type: 'string', required: true, min: 3, max: 255 } });
  const old = await db.one('SELECT * FROM cash_advances WHERE id = $1', [id]);
  if (!old) throw notFound('Transaction');
  if (Number(old.amount_paid) > 0) throw conflict('Payments were already deducted. It cannot be cancelled; record a manual payment for the balance instead.');
  if (old.status === 'cancelled') throw conflict('Already cancelled');
  await db.query(`UPDATE cash_advances SET status = 'cancelled' WHERE id = $1`, [id]);
  await audit.log(req, 'cash_advance.cancel', 'cash_advance', id, `Cancelled cash advance/deduction #${id} (₱${Number(old.amount).toFixed(2)}). Reason: ${d.reason}`);
  res.json({ ok: true });
});

// Manual repayment (worker paid back in cash)
router.post('/:id/payments', async (req, res) => {
  const id = idParam(req.params.id);
  const d = validate(req.body, { amount: { type: 'number', required: true, min: 0.01 }, payment_date: { type: 'date', required: true }, notes: { type: 'string', max: 255 } });
  const out = await db.tx(async (c) => {
    const ca = await c.one('SELECT * FROM cash_advances WHERE id = $1 FOR UPDATE', [id]);
    if (!ca) throw notFound('Transaction');
    if (!['unpaid', 'partially_paid'].includes(ca.status)) throw conflict('This transaction has no remaining balance');
    const balance = Math.round((ca.amount - ca.amount_paid) * 100) / 100;
    if (d.amount > balance) throw bad(`Amount exceeds the remaining balance (₱${balance.toFixed(2)})`);
    await c.query('INSERT INTO cash_advance_payments (cash_advance_id, amount, payment_date, notes, recorded_by) VALUES ($1,$2,$3,$4,$5)', [id, d.amount, d.payment_date, d.notes || 'Manual repayment', req.user.id]);
    await syncAdvance(c, id);
    await audit.log(req, 'cash_advance.payment', 'cash_advance', id, `Recorded manual repayment ₱${d.amount.toFixed(2)} for cash advance/deduction #${id}`, { conn: c });
    return c.one('SELECT *, (amount - amount_paid) AS balance FROM cash_advances WHERE id = $1', [id]);
  });
  res.json(out);
});

module.exports = router;
