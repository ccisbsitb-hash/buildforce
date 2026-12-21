import * as API from '../api.js';
import { setQuery } from '../app.js';
import { esc, $, $$, peso, num, fmtDate, icon, busy, options, field, loading, empty, today, addDays, toast } from '../ui.js';

const ICONS = { daily_attendance: 'calendar', weekly_attendance: 'calendar', monthly_attendance: 'calendar', employee_attendance: 'user', late_arrivals: 'clock', absences: 'x',
  overtime: 'clock', payroll: 'peso', salary_expenses: 'wallet', cash_advances: 'wallet', project_labor: 'building', employee_records: 'users' };
const REQUIRED = { employee_attendance: 'employee_id', payroll: 'payroll_id' };

export async function render(el, route) {
  const q = route.query;
  const [cat, emps, projects, payrolls] = await Promise.all([API.get('/reports'), API.get('/employees/options'), API.get('/projects/options'), API.get('/payroll')]);
  let type = q.type || 'daily_attendance';
  el.innerHTML = `
    <div class="page-head"><div><h1>Reports</h1><p>Filter, preview, export to Excel / CSV, or print to PDF.</p></div></div>
    <div class="grid g4 report-cards">${cat.map((r) => `<button class="card report-card ${r.key === type ? 'active' : ''}" data-k="${r.key}">${icon(ICONS[r.key] || 'report')}<span>${esc(r.title)}</span></button>`).join('')}</div>
    <div class="card mt"><h3 id="rt"></h3><form class="filters mt-s" id="rf" onsubmit="return false"></form>
      <div class="btn-group mb"><button class="btn primary" id="run">${icon('eye')} Preview</button><button class="btn" id="pdf">${icon('print')} Print / PDF</button><button class="btn" id="xl">${icon('download')} Excel</button><button class="btn" id="csv">CSV</button></div>
      <div id="out"></div></div>`;
  const t = today();
  const inputs = {
    date: () => field('Date', `<input type="date" name="date" value="${esc(q.date || t)}">`),
    month: () => field('Month', `<input type="month" name="month" value="${esc(q.month || t.slice(0, 7))}">`),
    from: () => field('From', `<input type="date" name="from" value="${esc(q.from || t.slice(0, 8) + '01')}">`),
    to: () => field('To', `<input type="date" name="to" value="${esc(q.to || t)}">`),
    project: () => field('Project', `<select name="project_id">${options(projects, q.project_id, { blank: 'All projects', text: (p) => p.name })}</select>`),
    employee: () => field('Worker', `<select name="employee_id">${options(emps, q.employee_id, { blank: type === 'employee_attendance' ? '— Select worker —' : 'All workers', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` })}</select>`),
    payroll: () => field('Payroll', `<select name="payroll_id">${options(payrolls, q.payroll_id || payrolls[0]?.id, { blank: '— Select payroll —', text: (p) => `${p.payroll_code} (${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}) ${p.status}` })}</select>`),
    ca_status: () => field('Status', `<select name="status">${options([{ id: 'open', name: 'With balance' }, { id: 'paid', name: 'Paid' }, { id: 'cancelled', name: 'Cancelled' }], q.status, { blank: 'All' })}</select>`),
    emp_status: () => field('Status', `<select name="status">${options(['active', 'inactive', 'on_leave', 'resigned', 'terminated', 'archived'], q.status, { blank: 'All (not archived)' })}</select>`),
  };
  const setup = () => {
    const r = cat.find((x) => x.key === type) || cat[0];
    $('#rt', el).textContent = r.title;
    $('#rf', el).innerHTML = r.filters.map((f) => (inputs[f] ? inputs[f]() : '')).join('') +
      (r.filters.includes('from') ? `<div class="field"><label>&nbsp;</label><div class="btn-group"><button type="button" class="btn sm" data-p="week">This week</button><button type="button" class="btn sm" data-p="month">This month</button><button type="button" class="btn sm" data-p="last">Last month</button></div></div>` : '');
    $$('[data-p]', el).forEach((b) => b.addEventListener('click', () => {
      const f = $('#rf', el);
      const [y, m] = t.split('-').map(Number);
      if (b.dataset.p === 'week') { const wd = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7; f.from.value = addDays(t, -wd); f.to.value = t; }
      if (b.dataset.p === 'month') { f.from.value = t.slice(0, 8) + '01'; f.to.value = t; }
      if (b.dataset.p === 'last') { const s = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10); f.from.value = s; f.to.value = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10); }
      run();
    }));
    $('#out', el).innerHTML = '';
  };
  const qs = () => {
    const p = {}; for (const i of $('#rf', el).elements) if (i.name && i.value) p[i.name] = i.value;
    return p;
  };
  const check = () => {
    const need = REQUIRED[type];
    if (need && !qs()[need]) { toast(need === 'payroll_id' ? 'Select a payroll' : 'Select a worker', 'error'); return false; }
    const p = qs(); if (p.from && p.to && p.to < p.from) { toast('"To" date must be on or after "From"', 'error'); return false; }
    return true;
  };
  const url = (format) => `/reports/${type}?` + new URLSearchParams({ ...qs(), format });
  const run = async () => {
    if (!check()) return;
    setQuery({ type, ...qs() });
    $('#out', el).innerHTML = loading('Building report…');
    try {
      const r = await API.get(url('json'));
      const fmt = (c, v) => (v === null || v === undefined || v === '' ? '' : c.money ? peso(v) : typeof v === 'number' ? num(v) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? `<span class="nowrap">${fmtDate(v)}</span>` : esc(v));
      const isNum = (c) => c.money || c.align === 'right' || typeof r.rows[0]?.[c.key] === 'number';
      $('#out', el).innerHTML = `<div class="small muted mb">${esc(r.title)}${r.subtitle ? ' • ' + esc(r.subtitle) : ''} • ${r.rows.length} row(s)</div>` + (r.rows.length
        ? `<div class="table-wrap"><table class="tbl"><thead><tr>${r.columns.map((c) => `<th class="${isNum(c) ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
          <tbody>${r.rows.map((row) => `<tr>${r.columns.map((c) => `<td class="${isNum(c) ? 'num' : ''}">${fmt(c, row[c.key])}</td>`).join('')}</tr>`).join('')}</tbody>
          ${r.totals ? `<tfoot><tr>${r.columns.map((c) => `<td class="${isNum(c) ? 'num' : ''}">${fmt(c, r.totals[c.key])}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`
        : empty('No data for these filters'));
    } catch (e) { $('#out', el).innerHTML = `<div class="alert error">${esc(e.message)}</div>`; }
  };
  $$('.report-card', el).forEach((b) => b.addEventListener('click', () => {
    type = b.dataset.k; $$('.report-card', el).forEach((x) => x.classList.toggle('active', x === b));
    for (const k of Object.keys(q)) delete q[k];
    setup(); setQuery({ type }); if (!REQUIRED[type] || type === 'payroll') run();
    $('#rt', el).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $('#run', el).addEventListener('click', run);
  $('#pdf', el).addEventListener('click', (e) => check() && busy(e.currentTarget, () => API.openPdf(url('pdf'))));
  $('#xl', el).addEventListener('click', (e) => check() && busy(e.currentTarget, () => API.download(url('xlsx'))));
  $('#csv', el).addEventListener('click', (e) => check() && busy(e.currentTarget, () => API.download(url('csv'))));
  setup();
  if (!REQUIRED[type] || qs()[REQUIRED[type]]) run();
}
