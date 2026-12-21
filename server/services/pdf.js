'use strict';
/**
 * PDF generation (pdfkit) — reports, payslips, employee profiles and ID cards.
 * Uses the bundled DejaVu Sans font so the Peso sign (₱) prints correctly.
 */
const path = require('path');
const PDFDocument = require('pdfkit');
const T = require('../lib/time');

const FONT = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const FONT_BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const NAVY = '#14213d', ORANGE = '#f97316', GRAY = '#6b7280', LIGHT = '#f3f4f6';

const peso = (n) => '₱' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function newDoc(opts = {}) {
  // font: start with our bundled font, so pdfkit never needs its built-in Helvetica file
  const doc = new PDFDocument({ font: FONT, size: opts.size || 'A4', layout: opts.layout || 'portrait', margin: opts.margin ?? 36, bufferPages: true, info: { Title: opts.title || 'Report', Creator: 'BuildForce' } });
  doc.registerFont('R', FONT);
  doc.registerFont('B', FONT_BOLD);
  doc.font('R');
  return doc;
}
function toBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}
async function fetchImage(url) {
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    // pdfkit supports JPEG and PNG only
    if (buf[0] === 0xff && buf[1] === 0xd8) return buf;
    if (buf[0] === 0x89 && buf[1] === 0x50) return buf;
    return null;
  } catch { return null; }
}
const isPdfImage = (buf) => buf && ((buf[0] === 0xff && buf[1] === 0xd8) || (buf[0] === 0x89 && buf[1] === 0x50));

function header(doc, company, title, subtitle, logo) {
  const x = doc.page.margins.left, w = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  let tx = x;
  if (logo) { try { doc.image(logo, x, doc.y, { fit: [46, 46] }); tx = x + 54; } catch { /* ignore bad image */ } }
  const top = doc.y;
  doc.font('B').fontSize(14).fillColor(NAVY).text(company.name || 'Company', tx, top, { width: w - (tx - x) });
  doc.font('R').fontSize(8).fillColor(GRAY).text([company.address, company.contact_number, company.email].filter(Boolean).join('  •  '), tx, doc.y, { width: w - (tx - x) });
  doc.y = Math.max(doc.y, top + 48);
  doc.moveTo(x, doc.y).lineTo(x + w, doc.y).lineWidth(2).strokeColor(ORANGE).stroke();
  doc.moveDown(0.5);
  doc.font('B').fontSize(13).fillColor(NAVY).text(title, x, doc.y, { width: w });
  if (subtitle) doc.font('R').fontSize(8.5).fillColor(GRAY).text(subtitle, { width: w });
  doc.moveDown(0.6);
  doc.fillColor('black');
}
function footer(doc) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - 24;
    const bm = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    doc.font('R').fontSize(7).fillColor(GRAY)
      .text(`Generated ${T.fmtDateTime(new Date())} (Asia/Manila)`, doc.page.margins.left, y, { lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, doc.page.margins.left, y, { width: doc.page.width - doc.page.margins.left - doc.page.margins.right, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bm;
  }
}

/**
 * Generic table report.
 * columns: [{ key, label, width?(relative), align?, money?:bool }]
 */
async function tableReport({ company, title, subtitle, columns, rows, totals, layout }) {
  const doc = newDoc({ layout: layout || (columns.length > 7 ? 'landscape' : 'portrait'), title });
  const logo = await fetchImage(company.logo_url);
  header(doc, company, title, subtitle, logo);
  const x0 = doc.page.margins.left;
  const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const rel = columns.map((c) => c.width || 1);
  const sum = rel.reduce((a, b) => a + b, 0);
  const widths = rel.map((r) => (r / sum) * W);
  const fs = columns.length > 10 ? 6.5 : columns.length > 7 ? 7.2 : 8;
  const fmt = (c, v) => (c.money ? peso(v) : v === null || v === undefined ? '' : String(v));

  const drawHead = () => {
    const y = doc.y;
    doc.rect(x0, y, W, 18).fill(NAVY);
    let x = x0;
    doc.font('B').fontSize(fs).fillColor('white');
    columns.forEach((c, i) => { doc.text(c.label, x + 3, y + 5, { width: widths[i] - 6, align: c.money || c.align === 'right' ? 'right' : 'left', lineBreak: false, ellipsis: true }); x += widths[i]; });
    doc.y = y + 18;
    doc.fillColor('black');
  };
  drawHead();
  const bottom = doc.page.height - doc.page.margins.bottom - 20;
  const drawRow = (r, idx, bold) => {
    doc.font(bold ? 'B' : 'R').fontSize(fs);
    const h = Math.max(14, ...columns.map((c, i) => doc.heightOfString(fmt(c, r[c.key]), { width: widths[i] - 6 }) + 6));
    if (doc.y + h > bottom) { doc.addPage(); drawHead(); doc.font(bold ? 'B' : 'R').fontSize(fs); }
    const y = doc.y;
    if (bold) doc.rect(x0, y, W, h).fill('#fde7d3');
    else if (idx % 2) doc.rect(x0, y, W, h).fill(LIGHT);
    doc.fillColor('black');
    let x = x0;
    columns.forEach((c, i) => { doc.text(fmt(c, r[c.key]), x + 3, y + 3, { width: widths[i] - 6, align: c.money || c.align === 'right' ? 'right' : 'left' }); x += widths[i]; });
    doc.y = y + h;
  };
  if (!rows.length) doc.font('R').fontSize(9).fillColor(GRAY).text('No records found for the selected filters.', x0, doc.y + 8);
  rows.forEach((r, i) => drawRow(r, i, false));
  if (totals) drawRow(totals, 0, true);
  footer(doc);
  return toBuffer(doc);
}

/** Payslips: one page per item (A5-ish halves on A4 portrait). */
async function payslips({ company, payroll, items }) {
  const doc = newDoc({ title: `Payslips ${payroll.payroll_code}` });
  const logo = await fetchImage(company.logo_url);
  items.forEach((it, idx) => {
    if (idx > 0) doc.addPage();
    payslipPage(doc, company, payroll, it, logo);
  });
  if (!items.length) doc.text('No payslips.');
  footer(doc);
  return toBuffer(doc);
}

function payslipPage(doc, company, p, it, logo) {
  header(doc, company, 'PAYSLIP', `${p.payroll_code}  •  Pay period ${T.fmtDate(p.period_start)} – ${T.fmtDate(p.period_end)}${p.pay_date ? '  •  Pay date ' + T.fmtDate(p.pay_date) : ''}`, logo);
  const x0 = doc.page.margins.left, W = doc.page.width - x0 - doc.page.margins.right;
  const info = [
    ['Employee', it.employee_name], ['Employee ID', it.employee_code], ['Position', it.position_name || '-'],
    ['Rate', it.salary_type === 'hourly' ? `${peso(it.hourly_rate)} / hour` : `${peso(it.daily_wage)} / day`],
  ];
  let y = doc.y;
  doc.rect(x0, y, W, 44).fill(LIGHT); doc.fillColor('black');
  info.forEach(([k, v], i) => {
    const cx = x0 + 8 + (i % 2) * (W / 2), cy = y + 6 + Math.floor(i / 2) * 18;
    doc.font('R').fontSize(7.5).fillColor(GRAY).text(k, cx, cy, { lineBreak: false });
    doc.font('B').fontSize(9).fillColor(NAVY).text(String(v), cx + 70, cy - 1, { width: W / 2 - 86, lineBreak: false, ellipsis: true });
  });
  doc.y = y + 54;
  const att = [
    ['Paid days worked', it.days_worked], ['Regular hours', it.regular_hours], ['Approved overtime hrs', it.overtime_hours],
    ['Paid leave days', it.paid_leave_days], ['Unpaid leave days', it.unpaid_leave_days], ['Absences (not paid)', it.absent_days],
    ['Holidays worked', it.holiday_days], ['Late (minutes)', it.late_minutes], ['Early out (minutes)', it.undertime_minutes],
  ];
  doc.font('B').fontSize(9.5).fillColor(NAVY).text('Attendance summary', x0, doc.y);
  y = doc.y + 3;
  att.forEach(([k, v], i) => {
    const cx = x0 + (i % 3) * (W / 3), cy = y + Math.floor(i / 3) * 15;
    doc.font('R').fontSize(8).fillColor(GRAY).text(k, cx, cy, { lineBreak: false });
    doc.font('B').fontSize(8.5).fillColor('black').text(String(v ?? 0), cx + 110, cy, { lineBreak: false });
  });
  doc.y = y + 50;
  const colW = (W - 16) / 2;
  const earnings = [['Basic salary', it.basic_pay], ['Holiday premium', it.holiday_pay], ['Overtime pay', it.overtime_pay], ['Allowances', it.allowances], ['Bonuses', it.bonuses], ['Other earnings', it.other_earnings]];
  const deductions = [[it.deduction_label || 'Standard deductions', it.standard_deductions], ['Late / early-out deduction', it.late_undertime_deduction]];
  for (const b of it.cash_advance_breakdown || []) deductions.push([`${b.type.replace(/_/g, ' ')}: ${b.description}`.slice(0, 40), b.amount]);
  for (const a of (it.adjustments || []).filter((a) => a.type === 'deduction')) deductions.push([`Adj: ${a.description}`.slice(0, 40), a.amount]);
  const earnAdj = (it.adjustments || []).filter((a) => a.type !== 'deduction');
  const box = (title, list, total, totalLabel, x) => {
    let yy = doc.y;
    doc.rect(x, yy, colW, 18).fill(NAVY);
    doc.font('B').fontSize(9).fillColor('white').text(title, x + 6, yy + 5);
    yy += 22;
    for (const [k, v] of list) {
      doc.font('R').fontSize(8.5).fillColor('black').text(k, x + 6, yy, { width: colW - 100, lineBreak: false, ellipsis: true });
      doc.text(peso(v), x + colW - 96, yy, { width: 90, align: 'right' });
      yy += 15;
    }
    doc.moveTo(x, yy + 2).lineTo(x + colW, yy + 2).strokeColor('#d1d5db').lineWidth(1).stroke();
    doc.font('B').fontSize(9).text(totalLabel, x + 6, yy + 7).text(peso(total), x + colW - 96, yy + 7, { width: 90, align: 'right' });
    return yy + 24;
  };
  const startY = doc.y;
  const y1 = box('EARNINGS', earnings, it.gross_pay, 'GROSS PAY', x0);
  doc.y = startY;
  const y2 = box('DEDUCTIONS', deductions, it.total_deductions, 'TOTAL DEDUCTIONS', x0 + colW + 16);
  doc.y = Math.max(y1, y2) + 6;
  if (earnAdj.length) {
    doc.font('R').fontSize(7.5).fillColor(GRAY).text('Adjustments included above: ' + earnAdj.map((a) => `${a.type.replace('_', ' ')} – ${a.description} (${peso(a.amount)})`).join('; '), x0, doc.y, { width: W });
    doc.moveDown(0.4);
  }
  y = doc.y;
  doc.rect(x0, y, W, 34).fill(ORANGE);
  doc.font('B').fontSize(12).fillColor('white').text('NET PAY', x0 + 10, y + 10).text(peso(it.net_pay), x0, y + 10, { width: W - 10, align: 'right' });
  doc.y = y + 44;
  doc.font('R').fontSize(8.5).fillColor('black').text(
    it.payment_status === 'paid'
      ? `Status: PAID on ${T.fmtDate(it.payment_date)} via ${String(it.payment_method).replace('_', ' ')}${it.payment_reference ? ' (Ref: ' + it.payment_reference + ')' : ''}`
      : `Status: ${p.status === 'draft' ? 'DRAFT — not yet approved' : 'UNPAID'}`, x0, doc.y);
  doc.moveDown(3);
  const sy = doc.y;
  doc.moveTo(x0, sy).lineTo(x0 + 180, sy).strokeColor('black').stroke();
  doc.moveTo(x0 + W - 180, sy).lineTo(x0 + W, sy).stroke();
  doc.fontSize(8).fillColor(GRAY).text('Prepared by', x0, sy + 4).text('Received by (signature over printed name)', x0 + W - 180, sy + 4, { width: 180, align: 'center' });
}

/** Employee profile sheet. */
async function employeeProfile({ company, e, photo, qr, barcode }) {
  const doc = newDoc({ title: `Employee ${e.employee_code}` });
  const logo = await fetchImage(company.logo_url);
  header(doc, company, 'EMPLOYEE INFORMATION SHEET', `${e.employee_code} • printed ${T.fmtDate(T.today())}`, logo);
  const x0 = doc.page.margins.left, W = doc.page.width - x0 - doc.page.margins.right;
  const top = doc.y;
  if (isPdfImage(photo)) { try { doc.image(photo, x0 + W - 110, top, { fit: [110, 110] }); } catch { /* ignore */ } }
  else doc.rect(x0 + W - 110, top, 110, 110).strokeColor('#d1d5db').stroke();
  const rows = [
    ['Full name', e.full_name], ['Employee ID', e.employee_code], ['Position', e.position_name], ['Employment type', label(e.employment_type)],
    ['Status', label(e.status)], ['Date hired', T.fmtDate(e.date_hired)], ['Gender', label(e.gender)], ['Birthday', T.fmtDate(e.birthday)],
    ['Age', e.age ?? ''], ['Address', e.address], ['Contact number', e.contact_number], ['Emergency contact', e.emergency_contact_name],
    ['Emergency number', e.emergency_contact_number], ['Assigned project', e.project_name || 'None'], ['Work schedule', e.schedule_name || 'Company default'],
    ['Salary type', label(e.salary_type)], ['Daily wage', peso(e.daily_wage)], ['Hourly rate', e.hourly_rate ? peso(e.hourly_rate) : '-'],
    ['Notes', e.notes || ''],
  ];
  let y = top;
  for (const [k, v] of rows) {
    doc.font('R').fontSize(8.5).fillColor(GRAY).text(k, x0, y, { width: 110 });
    doc.font('B').fontSize(9).fillColor('black').text(v == null || v === '' ? '-' : String(v), x0 + 115, y, { width: W - 245 });
    y = Math.max(doc.y, y + 14) + 3;
  }
  y = Math.max(y, top + 120) + 10;
  if (qr) doc.image(qr, x0, y, { fit: [110, 110] });
  if (barcode) doc.image(barcode, x0 + 140, y + 20, { fit: [240, 70] });
  doc.font('R').fontSize(7.5).fillColor(GRAY).text('Attendance QR code and barcode', x0, y + 115);
  footer(doc);
  return toBuffer(doc);
}

/** Printable ID cards (CR80 size 85.6 x 54 mm), 8 per A4 page, front side with QR + barcode. */
async function idCards({ company, employees }) {
  const doc = newDoc({ title: 'Employee ID Cards', margin: 28 });
  const logo = await fetchImage(company.logo_url);
  const mm = 72 / 25.4, cw = 85.6 * mm, ch = 54 * mm, gap = 10;
  const perRow = 2, perPage = 8;
  employees.forEach((e, i) => {
    if (i > 0 && i % perPage === 0) doc.addPage();
    const n = i % perPage, col = n % perRow, row = Math.floor(n / perRow);
    const x = doc.page.margins.left + col * (cw + gap) + 20, y = doc.page.margins.top + row * (ch + gap);
    doc.roundedRect(x, y, cw, ch, 8).lineWidth(0.8).strokeColor('#9ca3af').stroke();
    doc.save(); doc.roundedRect(x, y, cw, 26, 8).clip(); doc.rect(x, y, cw, 26).fill(NAVY); doc.restore();
    doc.rect(x, y + 24, cw, 3).fill(ORANGE);
    if (logo) { try { doc.image(logo, x + 6, y + 3, { fit: [20, 20] }); } catch { /* ignore */ } }
    doc.font('B').fontSize(9).fillColor('white').text(company.name || 'Company', x + (logo ? 30 : 8), y + 8, { width: cw - 40, lineBreak: false, ellipsis: true });
    const py = y + 32;
    if (isPdfImage(e.photo)) { try { doc.image(e.photo, x + 8, py, { fit: [52, 52] }); } catch { /* ignore */ } }
    else { doc.rect(x + 8, py, 52, 52).fill(LIGHT); doc.font('B').fontSize(18).fillColor(GRAY).text(initials(e.full_name), x + 8, py + 16, { width: 52, align: 'center' }); }
    doc.font('B').fontSize(8.5).fillColor(NAVY).text(e.full_name, x + 66, py, { width: cw - 140, height: 22 });
    doc.font('R').fontSize(7).fillColor('black').text(e.position_name || '', x + 66, py + 22, { width: cw - 140, lineBreak: false, ellipsis: true });
    doc.font('B').fontSize(7.5).fillColor(ORANGE).text(e.employee_code, x + 66, py + 33, { lineBreak: false });
    if (e.contact_number) doc.font('R').fontSize(6).fillColor(GRAY).text('Emergency: ' + (e.emergency_contact_number || e.contact_number), x + 66, py + 44, { width: cw - 140, lineBreak: false, ellipsis: true });
    doc.image(e.qr, x + cw - 70, py - 2, { fit: [64, 64] });
    if (e.barcode) { try { doc.image(e.barcode, x + 8, y + ch - 30, { fit: [cw - 16, 26], align: 'center' }); } catch { /* ignore */ } }
  });
  if (!employees.length) doc.text('No employees selected.');
  return toBuffer(doc);
}
const initials = (n) => String(n || '?').split(' ').filter(Boolean).map((s) => s[0]).slice(0, 2).join('').toUpperCase();
const label = (s) => (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : '');

module.exports = { tableReport, payslips, employeeProfile, idCards, peso, fetchImage, label };
