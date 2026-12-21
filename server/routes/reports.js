'use strict';
const router = require('express').Router();
const settingsLib = require('../lib/settings');
const { validate } = require('../lib/validate');
const { sendFile, toCsv } = require('../lib/http');
const reports = require('../services/reports');
const pdf = require('../services/pdf');
const excel = require('../services/excel');

router.get('/', (_req, res) => res.json(reports.catalog()));

router.get('/:type', async (req, res) => {
  const f = validate(req.query, {
    date: { type: 'date' }, from: { type: 'date' }, to: { type: 'date' }, month: { type: 'string', pattern: /^\d{4}-\d{2}$/ },
    project_id: { type: 'int' }, employee_id: { type: 'int' }, payroll_id: { type: 'int' }, status: { type: 'string', max: 20 },
    format: { type: 'enum', values: ['json', 'pdf', 'xlsx', 'csv'], default: 'json' },
  });
  const report = await reports.run(req.params.type, f);
  if (f.format === 'json') return res.json(report);
  const company = await settingsLib.get('company');
  const base = req.params.type.replace(/_/g, '-') + '-' + new Date().toISOString().slice(0, 10);
  if (f.format === 'pdf') return sendFile(res, await pdf.tableReport({ company, ...report }), `${base}.pdf`, 'application/pdf');
  if (f.format === 'csv') return sendFile(res, Buffer.from(toCsv(report.columns, [...report.rows, ...(report.totals ? [report.totals] : [])])), `${base}.csv`, 'text/csv; charset=utf-8');
  sendFile(res, await excel.workbook([{ name: report.title.slice(0, 31), ...report }], company.name), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

module.exports = router;
