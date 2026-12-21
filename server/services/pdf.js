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
/**
 * Employee ID cards — portrait CR80 size (54 × 85.6 mm), FRONT and BACK.
 * Page 1: up to 9 fronts. Page 2: the matching backs, mirrored left↔right so that
 * double-sided printing ("flip on long edge") lines each back up with its front.
 * Without a duplex printer: print both pages, cut along the dotted lines, glue back to back, laminate.
 */
const ID_STYLES = {
  official: { landscape: false, front: (...a) => idFrontGov(...a), back: (...a) => idBackGov(...a) },
  classic: { landscape: false, front: (...a) => idFront(...a), back: (...a) => idBack(...a) },
  modern: { landscape: false, front: (...a) => idFrontModern(...a), back: (...a) => idBackModern(...a) },
  landscape: { landscape: true, front: (...a) => idFrontWide(...a), back: (...a) => idBackWide(...a) },
};
async function idCards({ company, employees, style = 'classic' }) {
  const doc = newDoc({ title: 'Employee ID Cards', margin: 0 });
  const logo = await fetchImage(company.logo_url);
  const S = ID_STYLES[style] || ID_STYLES.classic;
  const mm = 72 / 25.4, GAP = 8 * mm;
  const W = (S.landscape ? 85.6 : 54) * mm, H = (S.landscape ? 54 : 85.6) * mm;
  const COLS = S.landscape ? 2 : 3, ROWS = S.landscape ? 4 : 3, PER = COLS * ROWS;
  const left = (doc.page.width - (COLS * W + (COLS - 1) * GAP)) / 2;
  const top = (doc.page.height - (ROWS * H + (ROWS - 1) * GAP)) / 2;
  const pos = (n, mirror) => {
    const col = n % COLS, row = Math.floor(n / COLS);
    return { x: left + (mirror ? COLS - 1 - col : col) * (W + GAP), y: top + row * (H + GAP) };
  };
  const firstPage = { v: true };
  const newPage = () => { if (firstPage.v) firstPage.v = false; else doc.addPage({ size: 'A4', layout: 'portrait', margin: 0 }); };
  for (let i = 0; i < Math.max(employees.length, 1); i += PER) {
    const group = employees.slice(i, i + PER);
    newPage(); pageNote(doc, 'FRONT — cut along the dotted lines');
    group.forEach((e, n) => { const { x, y } = pos(n, false); cutMarks(doc, x, y, W, H); S.front(doc, x, y, W, H, e, company, logo); });
    if (!group.length) doc.font('R').fontSize(12).fillColor(GRAY).text('No employees selected.', 40, 60);
    newPage(); pageNote(doc, 'BACK — print on the reverse side (flip on long edge), or cut and glue behind the matching front');
    group.forEach((e, n) => { const { x, y } = pos(n, true); cutMarks(doc, x, y, W, H); S.back(doc, x, y, W, H, e, company, logo); });
  }
  return toBuffer(doc);
}

function pageNote(doc, text) {
  doc.font('R').fontSize(7).fillColor('#9ca3af').text(text, 0, 12, { width: doc.page.width, align: 'center', lineBreak: false });
}
function cutMarks(doc, x, y, w, h) {
  doc.save().lineWidth(0.4).strokeColor('#cbd5e1').dash(2, { space: 2 }).rect(x - 3, y - 3, w + 6, h + 6).stroke().undash().restore();
}
/** diagonal construction "hazard" stripes inside a rectangle */
function hazard(doc, x, y, w, h, c1 = ORANGE, c2 = NAVY) {
  doc.save(); doc.rect(x, y, w, h).clip(); doc.rect(x, y, w, h).fill(c2);
  for (let sx = x - h; sx < x + w + h; sx += 10) doc.polygon([sx, y + h], [sx + 5, y + h], [sx + 5 + h, y], [sx + h, y]).fill(c1);
  doc.restore();
}
/** Shrink the font until the text fits in `maxLines` lines of `width`. */
function fitText(doc, text, font, size, min, width, maxLines) {
  doc.font(font);
  for (let s = size; s >= min; s -= 0.5) {
    doc.fontSize(s);
    if (doc.heightOfString(text, { width }) <= s * 1.25 * maxLines) return s;
  }
  return min;
}

function idFront(doc, x, y, W, H, e, company, logo) {
  const R = 9, pad = 10;
  doc.save();
  doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill('#ffffff');
  // header
  const hh = 70;
  doc.rect(x, y, W, hh).fill(NAVY);
  doc.save(); doc.rect(x, y, W, hh).clip();
  doc.circle(x + W + 10, y - 6, 52).fillOpacity(0.08).fill('#ffffff');
  doc.circle(x - 18, y + hh + 6, 40).fillOpacity(0.06).fill('#ffffff');
  doc.restore(); doc.fillOpacity(1);
  hazard(doc, x, y + hh, W, 5);
  // company
  let cx = x + pad;
  if (logo) { try { doc.image(logo, cx, y + 9, { fit: [18, 18] }); cx += 22; } catch { /* ignore */ } }
  else { doc.roundedRect(cx, y + 9, 18, 18, 4).fill(ORANGE); doc.font('B').fontSize(10).fillColor('#ffffff').text(initials(company.name || 'C').slice(0, 1), cx, y + 12.5, { width: 18, align: 'center', lineBreak: false }); cx += 22; }
  const cw = x + W - pad - cx;
  const cs = fitText(doc, company.name || 'Company', 'B', 8, 5.5, cw, 2);
  doc.font('B').fontSize(cs).fillColor('#ffffff').text(company.name || 'Company', cx, y + (doc.heightOfString(company.name || 'Company', { width: cw }) > cs * 1.3 ? 8 : 13), { width: cw, lineGap: -1 });
  doc.font('B').fontSize(5.5).fillColor(ORANGE).text('EMPLOYEE IDENTIFICATION CARD', x, y + 32, { width: W, align: 'center', characterSpacing: 0.6, lineBreak: false });
  // photo
  const ps = 62, px = x + (W - ps) / 2, py = y + 46;
  doc.roundedRect(px - 3, py - 3, ps + 6, ps + 6, 10).fill('#ffffff');
  doc.save(); doc.roundedRect(px, py, ps, ps, 8).clip();
  if (isPdfImage(e.photo)) {
    try { doc.image(e.photo, px, py, { cover: [ps, ps], align: 'center', valign: 'center' }); } catch { doc.rect(px, py, ps, ps).fill(LIGHT); }
  } else {
    doc.rect(px, py, ps, ps).fill('#e5e7eb');
    doc.font('B').fontSize(22).fillColor(GRAY).text(initials(e.full_name), px, py + ps / 2 - 13, { width: ps, align: 'center', lineBreak: false });
  }
  doc.restore();
  doc.roundedRect(px - 3, py - 3, ps + 6, ps + 6, 10).lineWidth(1.2).strokeColor(ORANGE).stroke();
  // name + position
  let ty = py + ps + 8;
  const name = String(e.full_name || '').toUpperCase();
  const ns = fitText(doc, name, 'B', 9.5, 6.5, W - 2 * pad, 2);
  doc.font('B').fontSize(ns).fillColor(NAVY).text(name, x + pad, ty, { width: W - 2 * pad, align: 'center', lineGap: -1 });
  ty = doc.y + 1;
  doc.font('B').fontSize(6.3).fillColor(ORANGE).text(String(e.position_name || 'Worker').toUpperCase(), x + pad, ty, { width: W - 2 * pad, align: 'center', characterSpacing: 0.3, lineBreak: false, ellipsis: true });
  // ID number pill
  const pillW = W - 2 * pad - 14, pillY = y + H - 92;
  doc.roundedRect(x + (W - pillW) / 2, pillY, pillW, 15, 7.5).fill(NAVY);
  doc.font('R').fontSize(5).fillColor('#cbd5e1').text('ID NO.', x + (W - pillW) / 2 + 8, pillY + 5.2, { lineBreak: false });
  doc.font('B').fontSize(8).fillColor('#ffffff').text(e.employee_code, x + (W - pillW) / 2, pillY + 3.6, { width: pillW - 8, align: 'right', lineBreak: false });
  // QR
  const qs = 56, qx = x + (W - qs) / 2, qy = y + H - 73;
  doc.roundedRect(qx - 2, qy - 2, qs + 4, qs + 4, 4).lineWidth(0.6).strokeColor('#e5e7eb').stroke();
  doc.image(e.qr, qx, qy, { fit: [qs, qs] });
  doc.font('R').fontSize(4.6).fillColor(GRAY).text('Scan for time in / time out', x, qy + qs + 2.5, { width: W, align: 'center', lineBreak: false });
  hazard(doc, x, y + H - 6, W, 6);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}

function idBack(doc, x, y, W, H, e, company) {
  const R = 9, pad = 10, iw = W - 2 * pad;
  doc.save();
  doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill('#ffffff');
  doc.rect(x, y, W, 22).fill(NAVY);
  hazard(doc, x, y + 22, W, 3);
  doc.font('B').fontSize(6.5).fillColor('#ffffff').text(company.name || 'Company', x + pad, y + 8, { width: iw, align: 'center', lineBreak: false, ellipsis: true });
  let ty = y + 33;
  const row = (labelText, value) => {
    if (!value) return;
    doc.font('B').fontSize(4.6).fillColor(ORANGE).text(labelText.toUpperCase(), x + pad, ty, { width: iw, characterSpacing: 0.4, lineBreak: false });
    ty += 6.2;
    doc.font('R').fontSize(6.4).fillColor('#111827').text(value, x + pad, ty, { width: iw, height: 16, ellipsis: true, lineGap: -0.5 });
    ty = Math.min(doc.y, ty + 16) + 3.5;
  };
  row('Employee', `${e.full_name} • ${e.employee_code}`);
  row('Employment', [label(e.employment_type), e.date_hired ? 'since ' + T.fmtDate(e.date_hired) : ''].filter(Boolean).join(' • '));
  row('Date of birth', e.birthday ? T.fmtDate(e.birthday) : '');
  row('Contact number', e.contact_number);
  row('In case of emergency', [e.emergency_contact_name, e.emergency_contact_number].filter(Boolean).join(' — ') || '');
  if (ty < y + H - 118) row('Address', e.address);
  // signature
  const sy = y + H - 92;
  doc.moveTo(x + pad + 8, sy).lineTo(x + W - pad - 8, sy).lineWidth(0.5).strokeColor('#9ca3af').stroke();
  doc.font('R').fontSize(4.8).fillColor(GRAY).text('Authorized signature', x, sy + 2.5, { width: W, align: 'center', lineBreak: false });
  // notice
  const ret = [company.address, company.contact_number].filter(Boolean).join(' • ');
  doc.font('R').fontSize(4.6).fillColor(GRAY).text(`This card is company property and must be shown on site. If found, please return to ${company.name || 'the company'}${ret ? ': ' + ret : '.'}`, x + pad, sy + 11, { width: iw, align: 'center', height: 22, ellipsis: true, lineGap: -0.5 });
  // barcode
  if (e.barcode) { try { doc.image(e.barcode, x + pad, y + H - 46, { fit: [iw, 30], align: 'center' }); } catch { /* ignore */ } }
  doc.font('R').fontSize(4.6).fillColor(GRAY).text('Valid only while employed', x, y + H - 14, { width: W, align: 'center', lineBreak: false });
  hazard(doc, x, y + H - 6, W, 6);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}

// ---------------------------------------------------------------- OFFICIAL (government-style, portrait)
/**
 * Light security background (fine wavy lines + rosette, like printed IDs).
 * Uses the pre-rendered image server/assets/security-bg.png, embedded ONCE per PDF and reused on
 * every card (keeps big batches small). Falls back to drawing the pattern if the image is missing.
 */
let secBgBuf;
function securityBg(doc, x, y, W, H) {
  if (secBgBuf === undefined) {
    try { secBgBuf = require('fs').readFileSync(path.join(__dirname, '..', 'assets', 'security-bg.png')); } catch { secBgBuf = null; }
  }
  if (secBgBuf) {
    try {
      if (!doc._idSecBg) doc._idSecBg = doc.openImage(secBgBuf);
      doc.save(); doc.rect(x, y, W, H).clip(); doc.image(doc._idSecBg, x, y, { width: W, height: H }); doc.restore();
      return;
    } catch { /* fall back to vector pattern */ }
  }
  securityPattern(doc, x, y, W, H);
}
/** The vector pattern (also used to generate security-bg.png). */
function securityPattern(doc, x, y, W, H) {
  doc.save(); doc.rect(x, y, W, H).clip();
  doc.rect(x, y, W, H).fill('#fbfcfe');
  doc.lineWidth(0.35);
  for (let k = 0; k < 30; k++) {
    const y0 = y + k * (H / 28);
    doc.moveTo(x, y0);
    for (let t = 0; t <= W; t += 3) doc.lineTo(x + t, y0 + 3.2 * Math.sin(t / 6.5 + k * 0.7));
    doc.strokeColor(k % 2 ? '#dbe5f1' : '#f6dcc8').stroke();
  }
  const cx = x + W / 2, cy = y + H * 0.56, R = W * 0.36;
  for (let r = 0; r < 4; r++) {
    for (let t = 0; t <= Math.PI * 2 + 0.01; t += 0.05) {
      const rr = R - r * 7 + 5 * Math.sin(12 * t + r);
      const px = cx + rr * Math.cos(t), py = cy + rr * Math.sin(t);
      if (t === 0) doc.moveTo(px, py); else doc.lineTo(px, py);
    }
    doc.strokeColor('#e3e9f2').stroke();
  }
  doc.restore();
}
function govHeader(doc, x, y, W, company, logo, compact) {
  const pad = 8;
  let tx = x + pad;
  const ls = compact ? 14 : 20;
  if (logo) { try { doc.image(logo, tx, y + 6, { fit: [ls, ls] }); tx += ls + 4; } catch { /* ignore */ } }
  else { doc.circle(tx + ls / 2, y + 6 + ls / 2, ls / 2).fill(NAVY); doc.font('B').fontSize(compact ? 7 : 9.5).fillColor('#ffffff').text(initials(company.name || 'C').slice(0, 1), tx, y + 6 + ls / 2 - (compact ? 4 : 5.5), { width: ls, align: 'center', lineBreak: false }); tx += ls + 4; }
  const tw = x + W - pad - tx;
  const name = String(company.name || 'Company').toUpperCase();
  doc.font('B').fontSize(fitText(doc, name, 'B', compact ? 6.5 : 7.5, 5, tw, 1)).fillColor(NAVY).text(name, tx, y + (compact ? 9 : 8), { width: tw, lineBreak: false, ellipsis: true });
  if (!compact) {
    const sub = [company.address, company.contact_number].filter(Boolean).join(' • ') || 'Attendance & Payroll';
    doc.font('R').fontSize(4.1).fillColor(GRAY).text(sub, tx, y + 17.5, { width: tw, height: 11, ellipsis: true, lineGap: -0.8 });
  }
  const ry = y + (compact ? 24 : 32);
  doc.rect(x, ry, W, 1.6).fill(NAVY); doc.rect(x, ry + 1.6, W, 1).fill(ORANGE);
  return ry + 2.6;
}
function govField(doc, labelText, value, fx, fy, fw, size = 7.2) {
  doc.font('R').fontSize(3.9).fillColor('#64748b').text(labelText, fx, fy, { width: fw, lineBreak: false, ellipsis: true });
  const v = String(value || '—');
  doc.font('B').fontSize(fitText(doc, v, 'B', size, 4.8, fw, 1)).fillColor('#0f172a').text(v, fx, fy + 4.8, { width: fw, lineBreak: false, ellipsis: true });
}
function splitName(e) {
  const last = e.last_name || String(e.full_name || '').split(' ').slice(-1)[0] || '';
  const given = e.first_name || String(e.full_name || '').split(' ').slice(0, -1).join(' ') || '';
  return { last: [last, e.suffix].filter(Boolean).join(' ').toUpperCase(), given: given.toUpperCase(), middle: String(e.middle_name || '').toUpperCase() };
}
function idFrontGov(doc, x, y, W, H, e, company, logo) {
  const R = 7, pad = 8;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  securityBg(doc, x, y, W, H);
  let cy = govHeader(doc, x, y, W, company, logo, false);
  doc.font('B').fontSize(5.6).fillColor(NAVY).text('EMPLOYEE IDENTIFICATION CARD', x, cy + 4, { width: W, align: 'center', characterSpacing: 0.5, lineBreak: false });
  doc.font('R').fontSize(3.9).fillColor(GRAY).text('Kard ng Pagkakakilanlan ng Empleyado', x, cy + 11.5, { width: W, align: 'center', lineBreak: false });
  // photo (passport style, left) + names (right)
  const py = cy + 20, pw = 58, ph = 70;
  doc.rect(x + pad - 1, py - 1, pw + 2, ph + 2).fill('#ffffff');
  doc.save(); doc.rect(x + pad, py, pw, ph).clip();
  if (isPdfImage(e.photo)) { try { doc.image(e.photo, x + pad, py, { cover: [pw, ph], align: 'center', valign: 'center' }); } catch { doc.rect(x + pad, py, pw, ph).fill(LIGHT); } }
  else { doc.rect(x + pad, py, pw, ph).fill('#e2e8f0'); doc.font('B').fontSize(20).fillColor('#94a3b8').text(initials(e.full_name), x + pad, py + ph / 2 - 12, { width: pw, align: 'center', lineBreak: false }); }
  doc.restore();
  doc.rect(x + pad - 1, py - 1, pw + 2, ph + 2).lineWidth(0.6).strokeColor('#94a3b8').stroke();
  const n = splitName(e), fx = x + pad + pw + 6, fw = x + W - pad - fx;
  govField(doc, 'Apelyido / Last Name', n.last, fx, py, fw, 8);
  govField(doc, 'Mga Pangalan / Given Names', n.given, fx, py + 17, fw, 7.5);
  govField(doc, 'Gitnang Apelyido / Middle Name', n.middle || '—', fx, py + 34, fw, 7);
  govField(doc, 'Kaarawan / Date of Birth', e.birthday ? T.fmtDate(e.birthday).toUpperCase() : '—', fx, py + 51, fw, 6.2);
  // position + employment rows
  let ry = py + ph + 7;
  govField(doc, 'Posisyon / Position', String(e.position_name || 'Worker').toUpperCase(), x + pad, ry, W - 2 * pad, 7.5);
  ry += 17;
  const half = (W - 2 * pad - 6) / 2;
  govField(doc, 'Uri / Employment Type', label(e.employment_type).toUpperCase(), x + pad, ry, half, 6);
  govField(doc, 'Petsa ng Pagpasok / Date Hired', e.date_hired ? T.fmtDate(e.date_hired).toUpperCase() : '—', x + pad + half + 6, ry, half, 6);
  ry += 17;
  govField(doc, 'Petsa ng Pagbigay / Date Issued', T.fmtDate(T.today()).toUpperCase(), x + pad, ry, half, 6);
  govField(doc, 'Bisa / Validity', 'WHILE EMPLOYED', x + pad + half + 6, ry, half, 6);
  // holder signature
  const sy = y + H - 44;
  doc.moveTo(x + pad + 14, sy).lineTo(x + W - pad - 14, sy).lineWidth(0.5).strokeColor('#475569').stroke();
  doc.font('R').fontSize(3.9).fillColor('#64748b').text('Lagda ng May-ari / Holder\'s Signature', x, sy + 2, { width: W, align: 'center', lineBreak: false });
  // ID number band
  doc.rect(x, y + H - 28, W, 28).fill(NAVY);
  doc.rect(x, y + H - 28, W, 1.2).fill(ORANGE);
  doc.font('R').fontSize(4.2).fillColor('#cbd5e1').text('ID NUMBER', x, y + H - 23, { width: W, align: 'center', characterSpacing: 0.8, lineBreak: false });
  doc.font('B').fontSize(11).fillColor('#ffffff').text(e.employee_code, x, y + H - 17, { width: W, align: 'center', characterSpacing: 1, lineBreak: false });
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#94a3b8').stroke();
}
function idBackGov(doc, x, y, W, H, e, company, logo) {
  const R = 7, pad = 8, iw = W - 2 * pad;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  securityBg(doc, x, y, W, H);
  let ry = govHeader(doc, x, y, W, company, logo, true) + 6;
  const half = (iw - 6) / 2;
  govField(doc, 'Kasarian / Sex', label(e.gender).toUpperCase() || '—', x + pad, ry, half, 6.2);
  govField(doc, 'Telepono / Contact No.', e.contact_number || '—', x + pad + half + 6, ry, half, 6.2);
  ry += 16;
  doc.font('R').fontSize(3.9).fillColor('#64748b').text('Tirahan / Address', x + pad, ry, { width: iw, lineBreak: false });
  doc.font('B').fontSize(5.8).fillColor('#0f172a').text(String(e.address || '—').toUpperCase(), x + pad, ry + 4.8, { width: iw, height: 15, ellipsis: true, lineGap: -0.5 });
  ry += 22;
  doc.font('B').fontSize(4.3).fillColor(ORANGE).text('IN CASE OF EMERGENCY, PLEASE NOTIFY', x + pad, ry, { width: iw, characterSpacing: 0.3, lineBreak: false });
  ry += 7;
  govField(doc, 'Pangalan / Name', String(e.emergency_contact_name || '—').toUpperCase(), x + pad, ry, half, 6);
  govField(doc, 'Telepono / Contact No.', e.emergency_contact_number || '—', x + pad + half + 6, ry, half, 6);
  ry += 18;
  // QR + barcode block
  const qs = 50;
  doc.rect(x + pad - 2, ry - 2, iw + 4, qs + 4).fill('#ffffff');
  doc.image(e.qr, x + pad, ry, { fit: [qs, qs] });
  const tx = x + pad + qs + 5, tw = x + W - pad - tx;
  doc.font('B').fontSize(5.4).fillColor(NAVY).text('ATTENDANCE CODE', tx, ry + 6, { width: tw, lineBreak: false });
  doc.font('R').fontSize(4.4).fillColor(GRAY).text('Scan the QR code or barcode at the site scanner for TIME IN and TIME OUT.', tx, ry + 14, { width: tw, lineGap: -0.5 });
  doc.font('B').fontSize(5.4).fillColor('#0f172a').text(e.employee_code, tx, ry + 38, { width: tw, lineBreak: false });
  ry += qs + 6;
  if (e.barcode) { doc.rect(x + pad - 2, ry - 1, iw + 4, 26).fill('#ffffff'); try { doc.image(e.barcode, x + pad, ry, { fit: [iw, 24], align: 'center' }); } catch { /* ignore */ } }
  // authorized signature + notice
  const sy = y + H - 30;
  doc.moveTo(x + W / 2 - 34, sy).lineTo(x + W / 2 + 34, sy).lineWidth(0.5).strokeColor('#475569').stroke();
  doc.font('R').fontSize(3.9).fillColor('#64748b').text('Authorized Signature', x, sy + 2, { width: W, align: 'center', lineBreak: false });
  doc.font('R').fontSize(3.9).fillColor(GRAY).text(`This card is the property of ${company.name || 'the company'} and is non-transferable. If found, please return to the company office.`, x + pad, sy + 8, { width: iw, align: 'center', height: 12, ellipsis: true, lineGap: -0.6 });
  doc.rect(x, y + H - 3, W, 3).fill(NAVY);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#94a3b8').stroke();
}

// ---------------------------------------------------------------- MODERN (portrait)
function idFrontModern(doc, x, y, W, H, e, company, logo) {
  const R = 10, pad = 11;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill('#ffffff');
  // diagonal header: navy with an orange slice
  const hy = 84;
  doc.polygon([x, y], [x + W, y], [x + W, y + hy - 26], [x, y + hy]).fill(NAVY);
  doc.polygon([x, y + hy], [x + W, y + hy - 26], [x + W, y + hy - 19], [x, y + hy + 7]).fill(ORANGE);
  doc.save(); doc.polygon([x, y], [x + W, y], [x + W, y + hy - 26], [x, y + hy]).clip();
  for (let i = 0; i < 6; i++) doc.moveTo(x + W - 60 + i * 9, y).lineTo(x + W + i * 9, y + 60).lineWidth(3).strokeOpacity(0.07).strokeColor('#ffffff').stroke();
  doc.restore(); doc.strokeOpacity(1);
  // company
  let tx = x + pad;
  if (logo) { try { doc.image(logo, tx, y + 10, { fit: [16, 16] }); tx += 20; } catch { /* ignore */ } }
  const cw = x + W - pad - tx;
  const cs = fitText(doc, company.name || 'Company', 'B', 7.5, 5.5, cw, 1);
  doc.font('B').fontSize(cs).fillColor('#ffffff').text(company.name || 'Company', tx, y + 13, { width: cw, lineBreak: false, ellipsis: true });
  // circular photo
  const ps = 64, cx = x + W / 2, cy = y + 74;
  doc.circle(cx, cy, ps / 2 + 4).fill('#ffffff');
  doc.save(); doc.circle(cx, cy, ps / 2).clip();
  if (isPdfImage(e.photo)) { try { doc.image(e.photo, cx - ps / 2, cy - ps / 2, { cover: [ps, ps], align: 'center', valign: 'center' }); } catch { doc.rect(cx - ps / 2, cy - ps / 2, ps, ps).fill(LIGHT); } }
  else { doc.rect(cx - ps / 2, cy - ps / 2, ps, ps).fill('#e5e7eb'); doc.font('B').fontSize(22).fillColor(GRAY).text(initials(e.full_name), cx - ps / 2, cy - 13, { width: ps, align: 'center', lineBreak: false }); }
  doc.restore();
  doc.circle(cx, cy, ps / 2 + 4).lineWidth(1.5).strokeColor(ORANGE).stroke();
  // name
  let ty = cy + ps / 2 + 9;
  const first = String(e.first_name || String(e.full_name || '').split(' ').slice(0, -1).join(' ') || e.full_name || '');
  const last = String(e.last_name || String(e.full_name || '').split(' ').slice(-1)[0] || '');
  const fs1 = fitText(doc, first, 'R', 8.5, 6, W - 2 * pad, 1);
  doc.font('R').fontSize(fs1).fillColor(NAVY).text(first, x + pad, ty, { width: W - 2 * pad, align: 'center', lineBreak: false, ellipsis: true });
  ty += fs1 + 2;
  const fs2 = fitText(doc, last.toUpperCase(), 'B', 11, 7, W - 2 * pad, 1);
  doc.font('B').fontSize(fs2).fillColor(NAVY).text(last.toUpperCase(), x + pad, ty, { width: W - 2 * pad, align: 'center', lineBreak: false, ellipsis: true });
  ty += fs2 + 4;
  // position chip
  const pos = String(e.position_name || 'Worker').toUpperCase();
  doc.font('B').fontSize(5.8); const pw = Math.min(W - 2 * pad, doc.widthOfString(pos) + 14);
  doc.roundedRect(x + (W - pw) / 2, ty, pw, 11, 5.5).fill(ORANGE);
  doc.fillColor('#ffffff').text(pos, x + (W - pw) / 2, ty + 3, { width: pw, align: 'center', lineBreak: false, ellipsis: true });
  // bottom: details left, QR right
  const by = y + H - 62;
  doc.moveTo(x + pad, by - 6).lineTo(x + W - pad, by - 6).lineWidth(0.5).strokeColor('#e5e7eb').stroke();
  const qs = 50;
  doc.image(e.qr, x + W - pad - qs + 3, by - 2, { fit: [qs, qs] });
  const kv = (k, v, yy) => {
    doc.font('R').fontSize(4.6).fillColor(GRAY).text(k.toUpperCase(), x + pad, yy, { characterSpacing: 0.4, lineBreak: false });
    doc.font('B').fontSize(7).fillColor(NAVY).text(v || '—', x + pad, yy + 5.5, { width: W - 2 * pad - qs - 2, lineBreak: false, ellipsis: true });
  };
  kv('ID No.', e.employee_code, by);
  kv('Type', label(e.employment_type), by + 16);
  kv('Since', e.date_hired ? T.fmtDate(e.date_hired) : '', by + 32);
  doc.rect(x, y + H - 4, W, 4).fill(ORANGE);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}
function idBackModern(doc, x, y, W, H, e, company) {
  const R = 10, pad = 11, iw = W - 2 * pad;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill(NAVY);
  doc.polygon([x, y + H], [x + W, y + H - 40], [x + W, y + H]).fill(ORANGE);
  doc.font('B').fontSize(7).fillColor('#ffffff').text(company.name || 'Company', x + pad, y + 13, { width: iw, align: 'center', lineBreak: false, ellipsis: true });
  doc.rect(x + W / 2 - 10, y + 24, 20, 1.5).fill(ORANGE);
  let ty = y + 34;
  const row = (k, v) => {
    if (!v) return;
    doc.font('B').fontSize(4.6).fillColor(ORANGE).text(k.toUpperCase(), x + pad, ty, { width: iw, characterSpacing: 0.4, lineBreak: false });
    ty += 6;
    doc.font('R').fontSize(6.3).fillColor('#ffffff').text(v, x + pad, ty, { width: iw, height: 15, ellipsis: true, lineGap: -0.5 });
    ty = Math.min(doc.y, ty + 15) + 3.5;
  };
  row('Date of birth', e.birthday ? T.fmtDate(e.birthday) : '');
  row('Contact number', e.contact_number);
  row('In case of emergency', [e.emergency_contact_name, e.emergency_contact_number].filter(Boolean).join(' — '));
  if (ty < y + H - 125) row('Address', e.address);
  // white panel with barcode
  const py = y + H - 100;
  doc.roundedRect(x + pad - 3, py, iw + 6, 40, 5).fill('#ffffff');
  if (e.barcode) { try { doc.image(e.barcode, x + pad + 2, py + 4, { fit: [iw - 4, 32], align: 'center' }); } catch { /* ignore */ } }
  const ret = [company.address, company.contact_number].filter(Boolean).join(' • ');
  doc.font('R').fontSize(4.6).fillColor('#cbd5e1').text(`Company property. If found, please return to ${company.name || 'the company'}${ret ? ': ' + ret : '.'}`, x + pad, py + 46, { width: iw, align: 'center', height: 18, ellipsis: true, lineGap: -0.5 });
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}

// ---------------------------------------------------------------- LANDSCAPE
function idFrontWide(doc, x, y, W, H, e, company, logo) {
  const R = 9, LW = 78;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill('#ffffff');
  // left navy panel with photo
  doc.rect(x, y, LW, H).fill(NAVY);
  hazard(doc, x + LW, y, 4, H);
  const ps = 62, px = x + (LW - ps) / 2, py = y + 24;
  doc.roundedRect(px - 2.5, py - 2.5, ps + 5, ps + 5, 7).fill(ORANGE);
  doc.save(); doc.roundedRect(px, py, ps, ps, 5).clip();
  if (isPdfImage(e.photo)) { try { doc.image(e.photo, px, py, { cover: [ps, ps], align: 'center', valign: 'center' }); } catch { doc.rect(px, py, ps, ps).fill(LIGHT); } }
  else { doc.rect(px, py, ps, ps).fill('#e5e7eb'); doc.font('B').fontSize(20).fillColor(GRAY).text(initials(e.full_name), px, py + ps / 2 - 12, { width: ps, align: 'center', lineBreak: false }); }
  doc.restore();
  doc.font('R').fontSize(4.6).fillColor('#94a3b8').text('ID NO.', x, py + ps + 9, { width: LW, align: 'center', characterSpacing: 0.5, lineBreak: false });
  doc.font('B').fontSize(9).fillColor('#ffffff').text(e.employee_code, x, py + ps + 15, { width: LW, align: 'center', lineBreak: false });
  doc.font('R').fontSize(4.4).fillColor(ORANGE).text(label(e.employment_type).toUpperCase(), x, py + ps + 28.5, { width: LW, align: 'center', characterSpacing: 0.4, lineBreak: false });
  // right side
  const rx = x + LW + 12, rw = W - LW - 20;
  let tx = rx;
  if (logo) { try { doc.image(logo, tx, y + 10, { fit: [14, 14] }); tx += 18; } catch { /* ignore */ } }
  doc.font('B').fontSize(fitText(doc, company.name || 'Company', 'B', 7.5, 5.5, rx + rw - tx, 1)).fillColor(NAVY).text(company.name || 'Company', tx, y + 13, { width: rx + rw - tx, lineBreak: false, ellipsis: true });
  doc.font('B').fontSize(4.8).fillColor(ORANGE).text('EMPLOYEE IDENTIFICATION CARD', rx, y + 26, { characterSpacing: 0.5, lineBreak: false });
  doc.rect(rx, y + 34, rw, 0.6).fill('#e5e7eb');
  const name = String(e.full_name || '').toUpperCase();
  const nw = rw - 58;
  const ns = fitText(doc, name, 'B', 10, 6.5, nw, 2);
  doc.font('B').fontSize(ns).fillColor(NAVY).text(name, rx, y + 44, { width: nw, lineGap: -1 });
  const posT = String(e.position_name || 'Worker').toUpperCase(), posY = doc.y + 2;
  doc.font('B').fontSize(fitText(doc, posT, 'B', 6.5, 4.5, nw, 1)).fillColor(ORANGE).text(posT, rx, posY, { width: nw, lineBreak: false, ellipsis: true });
  doc.font('R').fontSize(5.2).fillColor(GRAY).text(e.date_hired ? 'Since ' + T.fmtDate(e.date_hired) : '', rx, doc.y + 3, { width: nw, lineBreak: false });
  const qs = 54;
  doc.image(e.qr, x + W - 8 - qs, y + 40, { fit: [qs, qs] });
  doc.font('R').fontSize(4.2).fillColor(GRAY).text('Scan for attendance', x + W - 8 - qs, y + 40 + qs + 1, { width: qs, align: 'center', lineBreak: false });
  doc.rect(rx, y + H - 25, rw, 0.6).fill('#e5e7eb');
  doc.font('R').fontSize(4.6).fillColor(GRAY).text('Wear on site  •  Valid only while employed', rx, y + H - 18, { width: rw, lineBreak: false, ellipsis: true });
  doc.rect(x + LW + 4, y + H - 4, W - LW - 4, 4).fill(ORANGE);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}
function idBackWide(doc, x, y, W, H, e, company) {
  const R = 9, pad = 12, iw = W - 2 * pad;
  doc.save(); doc.roundedRect(x, y, W, H, R).clip();
  doc.rect(x, y, W, H).fill('#ffffff');
  doc.rect(x, y, W, 18).fill(NAVY);
  hazard(doc, x, y + 18, W, 3);
  doc.font('B').fontSize(6.5).fillColor('#ffffff').text(company.name || 'Company', x + pad, y + 6, { width: iw, align: 'center', lineBreak: false, ellipsis: true });
  const colW = iw / 2 - 4;
  const cell = (k, v, cx, cy) => {
    doc.font('B').fontSize(4.4).fillColor(ORANGE).text(k.toUpperCase(), cx, cy, { width: colW, characterSpacing: 0.4, lineBreak: false });
    doc.font('R').fontSize(6).fillColor('#111827').text(v || '—', cx, cy + 5.5, { width: colW, height: 14, ellipsis: true, lineGap: -0.5 });
  };
  cell('Date of birth', e.birthday ? T.fmtDate(e.birthday) : '', x + pad, y + 28);
  cell('Contact number', e.contact_number, x + pad + colW + 8, y + 28);
  cell('In case of emergency', [e.emergency_contact_name, e.emergency_contact_number].filter(Boolean).join(' — '), x + pad, y + 48);
  cell('Address', e.address, x + pad + colW + 8, y + 48);
  if (e.barcode) { try { doc.image(e.barcode, x + pad, y + H - 54, { fit: [iw * 0.62, 28] }); } catch { /* ignore */ } }
  const sx = x + pad + iw * 0.66;
  doc.moveTo(sx, y + H - 32).lineTo(x + W - pad, y + H - 32).lineWidth(0.5).strokeColor('#9ca3af').stroke();
  doc.font('R').fontSize(4.4).fillColor(GRAY).text('Authorized signature', sx, y + H - 29, { width: x + W - pad - sx, align: 'center', lineBreak: false });
  const ret = [company.address, company.contact_number].filter(Boolean).join(' • ');
  doc.font('R').fontSize(4.3).fillColor(GRAY).text(`Company property. If found, please return to ${company.name || 'the company'}${ret ? ': ' + ret : '.'}`, x + pad, y + H - 20, { width: iw, align: 'center', height: 12, ellipsis: true, lineGap: -0.5 });
  doc.rect(x, y + H - 4, W, 4).fill(ORANGE);
  doc.restore();
  doc.roundedRect(x, y, W, H, R).lineWidth(0.5).strokeColor('#d1d5db').stroke();
}

const initials = (n) => String(n || '?').split(' ').filter(Boolean).map((s) => s[0]).slice(0, 2).join('').toUpperCase();
const label = (s) => (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : '');

module.exports = { tableReport, payslips, employeeProfile, idCards, peso, fetchImage, label };
