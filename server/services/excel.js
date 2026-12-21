'use strict';
/** Excel (.xlsx) generation with ExcelJS. */
const ExcelJS = require('exceljs');

/** sheets: [{ name, title, subtitle, columns:[{key,label,money?,width?}], rows, totals }] */
async function workbook(sheets, companyName) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BuildForce';
  wb.created = new Date();
  for (const s of sheets) {
    const ws = wb.addWorksheet((s.name || 'Sheet').replace(/[\\/*?:[\]]/g, '').slice(0, 31));
    ws.addRow([companyName || '']).font = { bold: true, size: 13, color: { argb: 'FF14213D' } };
    ws.addRow([s.title || '']).font = { bold: true, size: 12 };
    if (s.subtitle) ws.addRow([s.subtitle]).font = { italic: true, color: { argb: 'FF6B7280' } };
    ws.addRow([]);
    const head = ws.addRow(s.columns.map((c) => c.label));
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } };
      cell.alignment = { vertical: 'middle', wrapText: true };
    });
    const headerRowNo = head.number;
    for (const r of s.rows) ws.addRow(s.columns.map((c) => cellValue(r[c.key])));
    if (s.totals) {
      const t = ws.addRow(s.columns.map((c) => cellValue(s.totals[c.key])));
      t.font = { bold: true };
      t.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE7D3' } }; });
    }
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = c.width ? Math.max(10, c.width * 12) : Math.min(40, Math.max(10, c.label.length + 4));
      if (c.money) col.numFmt = '"₱"#,##0.00';
    });
    ws.views = [{ state: 'frozen', ySplit: headerRowNo }];
    ws.autoFilter = { from: { row: headerRowNo, column: 1 }, to: { row: headerRowNo, column: s.columns.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v) && isNaN(Number(v))) return "'" + v; // formula injection guard
  return v;
}
module.exports = { workbook };
