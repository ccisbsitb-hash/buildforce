import * as API from '../api.js';
import { setQuery } from '../app.js';
import {
  esc, $, $$, num, fmtDate, fmtTime, fmtDateTime, fmtDateLong, badge, person, table, icon, modal, confirmDialog, toast, busy, formData, options, field,
  label, debounce, statusOfAttendance, askReason, loading, today, addDays, startOfWeek, localTime, localDate, empty, methodLabel,
} from '../ui.js';

let emps = [], projects = [];
const TABS = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['calendar', 'Calendar'], ['schedules', 'Work schedules'], ['holidays', 'Holidays'], ['scans', 'Scan log']];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export async function render(el, route) {
  [emps, projects] = await Promise.all([API.get('/employees/options'), API.get('/projects/options')]);
  const tab = route.query.tab || 'daily';
  el.innerHTML = `
    <div class="page-head"><div><h1>Attendance</h1><p>Time-in / time-out records in Philippine time. Corrections require a reason and are logged.</p></div>
      <div class="btn-group"><a class="btn primary" href="#/scanner">${icon('scan')} Scanner</a><button class="btn" id="manual">${icon('edit')} Manual entry</button></div></div>
    <div class="tabs" id="tabs">${TABS.map(([k, t]) => `<button data-t="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div>
    <div id="tab-body"></div>`;
  $('#manual', el).addEventListener('click', () => manualEntryModal(null, () => show(tab)));
  const show = (t) => {
    $$('#tabs button', el).forEach((b) => b.classList.toggle('active', b.dataset.t === t));
    const box = $('#tab-body', el);
    box.innerHTML = loading();
    ({ daily, weekly, monthly, calendar, schedules, holidays, scans })[t](box, t === tab ? route.query : {});
  };
  $$('#tabs button', el).forEach((b) => b.addEventListener('click', () => { setQuery({ tab: b.dataset.t }); show(b.dataset.t); }));
  show(tab);
}

const empOpts = (sel) => options(emps, sel, { blank: 'All workers', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` });
const projOpts = (sel, blank = 'All projects') => options(projects, sel, { blank, text: (p) => `${p.project_code} – ${p.name}` });

// ---------------------------------------------------------------- daily / range list
async function daily(box, q) {
  const t = today();
  box.innerHTML = `<div class="card">
    <form class="filters" id="f" onsubmit="return false">
      ${field('From', `<input type="date" name="from" value="${esc(q.from || q.date || t)}">`)}
      ${field('To', `<input type="date" name="to" value="${esc(q.to || q.date || t)}">`)}
      ${field('Worker', `<select name="employee_id">${empOpts(q.employee_id)}</select>`)}
      ${field('Project', `<select name="project_id">${projOpts(q.project_id)}</select>`)}
      ${field('Status', `<select name="status">${options(['working', 'present', 'late', 'half_day', 'incomplete', 'absent', 'early_out', 'ot_pending'], q.status, { blank: 'All', text: (x) => ({ ot_pending: 'Overtime pending', early_out: 'Early out' }[x] || label(x)) })}</select>`)}
      <input type="search" name="search" placeholder="Search worker…" value="${esc(q.search || '')}">
      <label class="check"><input type="checkbox" name="include_absent" ${q.include_absent ? 'checked' : ''}> Show absent</label>
    </form>
    <div class="row between mb no-print"><div class="btn-group">
      <button class="btn sm" data-r="today">Today</button><button class="btn sm" data-r="yesterday">Yesterday</button><button class="btn sm" data-r="week">This week</button><button class="btn sm" data-r="month">This month</button></div>
      <div class="btn-group"><button class="btn sm" id="ot-all">${icon('check')} Approve all pending OT</button><button class="btn sm" id="x-xlsx">${icon('download')} Excel</button><button class="btn sm" id="x-csv">CSV</button><button class="btn sm" id="x-pdf">${icon('print')} Print / PDF</button></div></div>
    <div id="list">${loading()}</div></div>`;
  const f = $('#f', box);
  const qs = () => { const d = formData(f); if (d.include_absent) d.include_absent = 'true'; else delete d.include_absent; return new URLSearchParams(Object.entries(d).filter(([, v]) => v)).toString(); };
  const load = async () => {
    if (f.from.value && f.to.value && f.to.value < f.from.value) f.to.value = f.from.value;
    setQuery({ tab: 'daily', ...Object.fromEntries(new URLSearchParams(qs())) });
    const r = await API.get('/attendance?' + qs());
    const tot = r.rows.reduce((a, x) => { a.h += Number(x.total_hours || 0); a.ot += Number(x.overtime_hours || 0); return a; }, { h: 0, ot: 0 });
    $('#list', box).innerHTML = `<div class="small muted mb">${r.rows.length} record(s) • ${fmtDate(r.from)}${r.to !== r.from ? ' – ' + fmtDate(r.to) : ''}</div>` + table([
      { label: 'Date', render: (x) => fmtDate(x.work_date), cls: 'nowrap' },
      { label: 'Employee ID', render: (x) => esc(x.employee_code), cls: 'nowrap hide-sm' },
      { label: 'Worker', render: (x) => person(`${x.first_name} ${x.last_name}`, x.photo_url) },
      { label: 'Position', render: (x) => esc(x.position_name || '—'), cls: 'hide-sm' },
      { label: 'Project', render: (x) => esc(x.project_name || '—'), cls: 'hide-sm' },
      { label: 'Time In', render: (x) => (x.time_in ? `${fmtTime(x.time_in)}<div class="small muted">${esc(methodLabel(x.time_in_method))}</div>` : '—'), cls: 'nowrap' },
      { label: 'Time Out', render: (x) => (x.time_out ? `${fmtTime(x.time_out)}${localDate(x.time_out) !== x.work_date ? ' <span class="small">(+1)</span>' : ''}` : '—'), cls: 'nowrap' },
      { label: 'Total Hours', render: (x) => num(x.total_hours), cls: 'num' },
      { label: 'Status', render: (x) => statusOfAttendance(x) + (x.is_manual ? ' ' + badge('', 'Edited') : '') },
      { label: '', render: (x) => (x.id ? `<div class="btn-group no-print"><button class="btn sm" data-edit="${x.id}">Correct</button>${x.overtime_hours > 0 && !x.overtime_approved && x.time_out ? `<button class="btn sm success" data-ot="${x.id}">Approve OT</button>` : ''}<button class="icon-btn" title="History" data-hist="${x.id}">${icon('log')}</button><button class="icon-btn" title="Delete" data-del="${x.id}">${icon('trash')}</button></div>`
        : `<button class="btn sm no-print" data-add="${x.employee_id}" data-date="${x.work_date}">Add record</button>`) },
    ], r.rows, {
      emptyTitle: 'No attendance records', emptyText: 'Change the filters or record attendance with the scanner.',
      foot: r.rows.length ? `<tr><td colspan="7">TOTAL</td><td class="num">${num(tot.h)}</td><td colspan="2">OT: ${num(tot.ot)} hrs</td></tr>` : '',
    });
    const byId = Object.fromEntries(r.rows.filter((x) => x.id).map((x) => [x.id, x]));
    $$('[data-edit]', box).forEach((b) => b.addEventListener('click', () => correctModal(byId[b.dataset.edit], load)));
    $$('[data-ot]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => { await API.post(`/attendance/${b.dataset.ot}/overtime`, { approved: true }); toast('Overtime approved', 'success'); load(); })));
    $$('[data-hist]', box).forEach((b) => b.addEventListener('click', () => historyModal(b.dataset.hist)));
    $$('[data-del]', box).forEach((b) => b.addEventListener('click', () => deleteRecord(byId[b.dataset.del], load)));
    $$('[data-add]', box).forEach((b) => b.addEventListener('click', () => manualEntryModal({ employee_id: b.dataset.add, work_date: b.dataset.date }, load)));
  };
  f.addEventListener('change', load);
  f.addEventListener('input', debounce((e) => { if (e.target.type === 'search') load(); }, 350));
  $$('[data-r]', box).forEach((b) => b.addEventListener('click', () => {
    const t2 = today();
    const r = { today: [t2, t2], yesterday: [addDays(t2, -1), addDays(t2, -1)], week: [startOfWeek(t2), t2], month: [t2.slice(0, 8) + '01', t2] }[b.dataset.r];
    f.from.value = r[0]; f.to.value = r[1]; load();
  }));
  $('#x-xlsx', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.download('/attendance/export?format=xlsx&' + qs())));
  $('#x-csv', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.download('/attendance/export?format=csv&' + qs())));
  $('#x-pdf', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf('/attendance/export?format=pdf&' + qs())));
  $('#ot-all', box).addEventListener('click', async (e) => {
    if (!(await confirmDialog(`Approve ALL pending overtime from ${fmtDate(f.from.value)} to ${fmtDate(f.to.value)}?`, { ok: 'Approve all' }))) return;
    busy(e.target, async () => { const r = await API.post('/attendance/overtime/approve-all', { from: f.from.value, to: f.to.value }); toast(`${r.approved} overtime record(s) approved`, 'success'); load(); });
  });
  await load();
}

export function manualEntryModal(pre, onDone) {
  pre = pre || {};
  const m = modal({
    title: 'Manual attendance entry',
    body: `<div class="alert warn mb">Use only for emergencies (no phone, broken scanner, forgotten ID). The entry is marked as manual and logged with your name.</div>
    <form id="mf" class="form-grid">
      ${field('Worker', `<select name="employee_id" required>${options(emps.filter((e) => e.status === 'active'), pre.employee_id, { blank: '— Select worker —', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` })}</select>`, { req: true, full: true })}
      ${field('Work date', `<input type="date" name="work_date" required max="${today()}" value="${esc(pre.work_date || today())}">`, { req: true })}
      ${field('Project / site', `<select name="project_id">${projOpts(null, "Worker's assigned project")}</select>`)}
      ${field('Time in', '<input type="time" name="time_in" required>', { req: true })}
      ${field('Time out', '<input type="time" name="time_out">', { hint: 'Leave empty if the worker is still working' })}
      <label class="check field full"><input type="checkbox" name="overtime_approved"> Approve overtime (if any)</label>
      ${field('Reason', '<textarea name="reason" required maxlength="255" placeholder="Why is this entered manually?"></textarea>', { req: true, full: true })}
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save attendance</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#mf', m.el); if (!f.reportValidity()) return;
    await API.post('/attendance/manual', formData(f));
    m.close(); toast('Attendance saved', 'success'); onDone && onDone();
  }));
}

function correctModal(r, onDone) {
  const outDate = r.time_out ? localDate(r.time_out) : r.work_date;
  const m = modal({
    title: `Correct attendance — ${r.first_name} ${r.last_name}`,
    body: `<p class="muted" style="margin-top:0">${fmtDateLong(r.work_date)}. Current: in ${fmtTime(r.time_in)}, out ${fmtTime(r.time_out)}. Hours, lateness, early-out and overtime are recalculated automatically.</p>
    <form id="cf" class="form-grid">
      ${field('Time in', `<input type="time" name="time_in" required value="${localTime(r.time_in)}">`, { req: true })}
      ${field('Project / site', `<select name="project_id">${projOpts(r.project_id, '— None —')}</select>`)}
      ${field('Time out', `<input type="time" name="time_out" value="${localTime(r.time_out)}">`, { hint: 'Clear it to mark as still working / incomplete' })}
      ${field('Time out date', `<input type="date" name="time_out_date" value="${outDate}">`, { hint: 'Change only for overnight shifts' })}
      <label class="check field full"><input type="checkbox" name="overtime_approved" ${r.overtime_approved ? 'checked' : ''}> Overtime approved</label>
      ${field('Reason for correction', '<textarea name="reason" required maxlength="255"></textarea>', { req: true, full: true })}
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save correction</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#cf', m.el); if (!f.reportValidity()) return;
    const d = formData(f);
    if (!d.time_out) { d.time_out = null; delete d.time_out_date; }
    await API.patch(`/attendance/${r.id}`, d);
    m.close(); toast('Attendance corrected and logged', 'success'); onDone && onDone();
  }));
}

async function deleteRecord(r, onDone) {
  const reason = await askReason(`Delete the attendance of ${r.first_name} ${r.last_name} on ${fmtDate(r.work_date)}? This cannot be undone.`, { title: 'Delete attendance', ok: 'Delete', danger: true });
  if (!reason) return;
  await busy(null, async () => { await API.del(`/attendance/${r.id}`, { reason }); toast('Attendance deleted', 'success'); onDone(); });
}

async function historyModal(id) {
  const m = modal({ title: 'Attendance change history', body: loading(), size: 'wide' });
  const rows = await API.get(`/attendance/${id}/history`);
  m.body.innerHTML = rows.length ? rows.map((r) => `<div class="announce"><b>${esc(label(r.action.split('.')[1]))}</b> by ${esc(r.user_name)} • ${fmtDateTime(r.created_at)}<div class="msg">${esc(r.description)}</div>
    ${r.old_values ? `<div class="small muted mt-s">Before: ${esc(fmtVals(r.old_values))}<br>After: ${esc(fmtVals(r.new_values))}</div>` : ''}</div>`).join('') : empty('No corrections recorded', 'This record was captured by the scanner and never changed.');
}
const fmtVals = (o) => Object.entries(o || {}).map(([k, v]) => `${label(k)}: ${/time_(in|out)$/.test(k) && v ? fmtDateTime(v) : v}`).join(' • ');

// ---------------------------------------------------------------- weekly
async function weekly(box, q) {
  let date = q.date || today();
  const draw = async () => {
    const d = await API.get(`/attendance/weekly?date=${date}${projSel.value ? '&project_id=' + projSel.value : ''}`);
    const hol = Object.fromEntries(d.holidays.map((h) => [h.holiday_date, h]));
    $('#wk', box).innerHTML = `<div class="row between mb"><b>${fmtDate(d.days[0])} – ${fmtDate(d.days[6])}</b><div class="legend"><span style="--c:#dcfce7">Present</span><span style="--c:#fef3c7">Late</span><span style="--c:#dbeafe">Working</span><span style="--c:#fee2e2">Absent / incomplete</span><span style="--c:#ede9fe">Half day</span></div></div>` +
      (d.rows.length ? `<div class="table-wrap"><table class="tbl week-grid"><thead><tr><th>Worker</th>${d.days.map((x) => `<th class="center">${DOW[new Date(x + 'T00:00:00Z').getUTCDay()]}<br>${x.slice(8)}${hol[x] ? `<br><span class="badge orange" title="${esc(hol[x].name)}">Holiday</span>` : ''}</th>`).join('')}<th class="num">Days</th><th class="num">Hours</th><th class="num">OT</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.employee_code)}</div></td>${d.days.map((x) => cell(r.days[x])).join('')}<td class="num">${num(r.paid_days)}</td><td class="num">${num(r.total_hours)}</td><td class="num">${num(r.ot)}</td></tr>`).join('')}
      </tbody></table></div>` : empty('No attendance this week'));
  };
  const cell = (c) => {
    if (!c) return '<td class="cell muted">·</td>';
    const bg = { present: '#dcfce7', late: '#fef3c7', working: '#dbeafe', absent: '#fee2e2', incomplete: '#fee2e2', half_day: '#ede9fe' }[c.status] || '#f3f4f6';
    return `<td class="cell" style="background:${bg}" title="${esc(label(c.status))}">${c.status === 'absent' ? 'A' : `${fmtTime(c.time_in).replace(' ', '')}<br>${c.time_out ? num(c.hours) + 'h' : 'IN'}`}${c.late ? '<br><span class="small">L' + c.late + '</span>' : ''}</td>`;
  };
  box.innerHTML = `<div class="card"><div class="filters"><button class="btn" id="prev">← Prev week</button><input type="date" id="wd" value="${date}"><button class="btn" id="next">Next week →</button>
    <select id="wp">${projOpts(q.project_id)}</select><button class="btn" id="pdf">${icon('print')} PDF</button><button class="btn" id="xl">${icon('download')} Excel</button></div><div id="wk">${loading()}</div></div>`;
  const projSel = $('#wp', box);
  $('#prev', box).addEventListener('click', () => { date = addDays(date, -7); $('#wd', box).value = date; draw(); });
  $('#next', box).addEventListener('click', () => { date = addDays(date, 7); $('#wd', box).value = date; draw(); });
  $('#wd', box).addEventListener('change', (e) => { date = e.target.value || today(); draw(); });
  projSel.addEventListener('change', draw);
  $('#pdf', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/reports/weekly_attendance?format=pdf&date=${date}&project_id=${projSel.value}`)));
  $('#xl', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/reports/weekly_attendance?format=xlsx&date=${date}&project_id=${projSel.value}`)));
  await draw();
}

// ---------------------------------------------------------------- monthly
async function monthly(box, q) {
  const month = q.month || today().slice(0, 7);
  box.innerHTML = `<div class="card"><div class="filters"><input type="month" id="mm" value="${month}"><select id="mp">${projOpts(q.project_id)}</select>
    <button class="btn" id="pdf">${icon('print')} PDF</button><button class="btn" id="xl">${icon('download')} Excel</button></div><div id="mt">${loading()}</div></div>`;
  const draw = async () => {
    const m = $('#mm', box).value || today().slice(0, 7);
    const r = await API.get(`/attendance/monthly?month=${m}&project_id=${$('#mp', box).value}`);
    $('#mt', box).innerHTML = `<h3 class="mb">${esc(r.title)}</h3>` + table(r.columns.map((c) => ({ label: c.label, render: (x) => esc(x[c.key] ?? ''), cls: typeof r.rows[0]?.[c.key] === 'number' ? 'num' : '' })), r.rows,
      { emptyTitle: 'No attendance this month', foot: r.totals && r.rows.length ? `<tr>${r.columns.map((c) => `<td class="${typeof r.totals[c.key] === 'number' ? 'num' : ''}">${esc(r.totals[c.key] ?? '')}</td>`).join('')}</tr>` : '' });
  };
  $('#mm', box).addEventListener('change', draw); $('#mp', box).addEventListener('change', draw);
  $('#pdf', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/reports/monthly_attendance?format=pdf&month=${$('#mm', box).value}&project_id=${$('#mp', box).value}`)));
  $('#xl', box).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/reports/monthly_attendance?format=xlsx&month=${$('#mm', box).value}&project_id=${$('#mp', box).value}`)));
  await draw();
}

// ---------------------------------------------------------------- calendar
async function calendar(box, q) {
  let month = q.month || today().slice(0, 7);
  box.innerHTML = `<div class="card"><div class="filters">
      <button class="btn" id="prev">←</button><input type="month" id="cm" value="${month}"><button class="btn" id="next">→</button>
      <select id="ce">${empOpts(q.employee_id)}</select><select id="cp">${projOpts(q.project_id)}</select>
      <select id="cs">${options(['present', 'late', 'working', 'incomplete', 'half_day', 'absent', 'on_leave'], q.status, { blank: 'All statuses' })}</select></div>
    <div class="legend mb"><span style="--c:#dcfce7">Present</span><span style="--c:#fef3c7">Late</span><span style="--c:#fee2e2">Absent / missing TIME OUT</span><span style="--c:#ede9fe">On leave / half day</span><span style="--c:#fff7ed">Holiday</span><span style="--c:#f1f5f9">Rest day</span></div>
    <div id="cal">${loading()}</div></div>`;
  const draw = async () => {
    const qs = `month=${month}&employee_id=${$('#ce', box).value}&project_id=${$('#cp', box).value}&status=${$('#cs', box).value}`;
    const d = await API.get('/attendance/calendar?' + qs);
    const hol = Object.fromEntries(d.holidays.map((h) => [h.holiday_date, h]));
    const first = new Date(d.from + 'T00:00:00Z').getUTCDay();
    const single = !!$('#ce', box).value;
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<div class="day out"></div>');
    for (const [date, x] of Object.entries(d.days)) {
      const wd = new Date(date + 'T00:00:00Z').getUTCDay();
      const rest = d.rest_days.includes(wd);
      const h = hol[date];
      let inner = '';
      if (single) {
        const rec = x.records[0];
        if (rec) {
          const c = { present: ['#dcfce7', '#166534'], late: ['#fef3c7', '#92400e'], working: ['#dbeafe', '#1e40af'], incomplete: ['#fee2e2', '#991b1b'], absent: ['#fee2e2', '#991b1b'], half_day: ['#ede9fe', '#5b21b6'], on_leave: ['#ede9fe', '#5b21b6'] }[rec.status] || ['#f3f4f6', '#374151'];
          inner = `<span class="pill" style="background:${c[0]};color:${c[1]}">${esc(label(rec.status === 'on_leave' ? rec.leave_type + ' leave' : rec.status))}</span>${rec.time_in ? `<span>${fmtTime(rec.time_in)}–${rec.time_out ? fmtTime(rec.time_out) : '??'}</span>` : ''}`;
        }
      } else {
        if (x.present) inner += `<span class="pill" style="background:#dcfce7;color:#166534">${x.present} present</span>`;
        if (x.late) inner += `<span class="pill" style="background:#fef3c7;color:#92400e">${x.late} late</span>`;
        if (x.absent) inner += `<span class="pill" style="background:#fee2e2;color:#991b1b">${x.absent} absent</span>`;
        if (x.incomplete) inner += `<span class="pill" style="background:#fee2e2;color:#991b1b">${x.incomplete} incomplete</span>`;
        if (x.on_leave) inner += `<span class="pill" style="background:#ede9fe;color:#5b21b6">${x.on_leave} on leave</span>`;
      }
      cells.push(`<div class="day ${rest ? 'rest' : ''} ${h ? 'holiday' : ''} ${date === today() ? 'today' : ''}" data-d="${date}"><div class="n"><span>${Number(date.slice(8))}</span>${h ? `<span class="small text-orange" title="${esc(h.name)}">★</span>` : rest ? '<span class="small muted">rest</span>' : ''}</div>${h ? `<span class="small text-orange" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(h.name)}</span>` : ''}${inner}</div>`);
    }
    $('#cal', box).innerHTML = `<div class="cal">${DOW.map((x) => `<div class="dow">${x}</div>`).join('')}${cells.join('')}</div>`;
    $$('.day[data-d]', box).forEach((c) => c.addEventListener('click', () => dayModal(c.dataset.d, d.days[c.dataset.d], hol[c.dataset.d])));
  };
  const go = (n) => { const [y, mo] = month.split('-').map(Number); const dt = new Date(Date.UTC(y, mo - 1 + n, 1)); month = dt.toISOString().slice(0, 7); $('#cm', box).value = month; draw(); };
  $('#prev', box).addEventListener('click', () => go(-1)); $('#next', box).addEventListener('click', () => go(1));
  $('#cm', box).addEventListener('change', (e) => { month = e.target.value || today().slice(0, 7); draw(); });
  ['#ce', '#cp', '#cs'].forEach((s) => $(s, box).addEventListener('change', draw));
  await draw();
}
function dayModal(date, x, h) {
  modal({
    title: fmtDateLong(date), size: 'wide',
    body: (h ? `<div class="alert warn mb">Holiday: <b>${esc(h.name)}</b> (${esc(h.type)})</div>` : '') + table([
      { label: 'Worker', render: (r) => esc(r.name) }, { label: 'In', render: (r) => fmtTime(r.time_in) }, { label: 'Out', render: (r) => fmtTime(r.time_out) },
      { label: 'Hours', render: (r) => num(r.hours || 0), cls: 'num' }, { label: 'Status', render: (r) => badge(r.status, r.status === 'on_leave' ? `${label(r.leave_type)} leave` : null) + (r.late ? ' ' + badge('late', `Late ${r.late}m`) : '') },
    ], x.records, { emptyTitle: 'No records on this day' }) + `<div class="mt"><a class="btn sm" href="#/attendance?tab=daily&from=${date}&to=${date}&include_absent=true">Open in daily list</a></div>`,
  });
}

// ---------------------------------------------------------------- schedules
async function schedules(box) {
  const [rows, settings] = await Promise.all([API.get('/schedules'), API.get('/settings')]);
  const a = settings.attendance;
  box.innerHTML = `<div class="card"><div class="row between mb"><div><h3>Daily work schedules (shifts)</h3><p class="muted small" style="margin:4px 0 0">Workers without a schedule use the company default: ${esc(a.time_in)}–${esc(a.time_out)}, ${a.grace_minutes} min grace, ${a.required_hours} required hours.</p></div><button class="btn primary" id="add">${icon('plus')} Add schedule</button></div>
  ${table([
    { label: 'Name', render: (r) => `<b>${esc(r.name)}</b>` }, { label: 'Time in', render: (r) => esc(r.time_in) }, { label: 'Time out', render: (r) => esc(r.time_out) },
    { label: 'Break', render: (r) => `${r.break_minutes} min` }, { label: 'Grace', render: (r) => `${r.grace_minutes} min` }, { label: 'Required hrs', render: (r) => num(r.required_hours), cls: 'num' },
    { label: 'Rest days', render: (r) => esc(r.rest_days.map((d) => DOW[d]).join(', ') || 'None') }, { label: 'Workers', render: (r) => r.employees, cls: 'num' },
    { label: 'Status', render: (r) => badge(r.is_active ? 'active' : 'inactive') },
    { label: '', render: (r) => `<button class="btn sm" data-e="${r.id}">Edit</button> <button class="icon-btn" data-d="${r.id}">${icon('trash')}</button>` },
  ], rows, { emptyTitle: 'No schedules yet' })}</div>`;
  const reload = () => schedules(box);
  $('#add', box).addEventListener('click', () => scheduleForm(null, reload));
  $$('[data-e]', box).forEach((b) => b.addEventListener('click', () => scheduleForm(rows.find((r) => String(r.id) === b.dataset.e), reload)));
  $$('[data-d]', box).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('Delete this schedule? Workers using it will use the company default schedule.', { danger: true, ok: 'Delete' }))) return;
    busy(b, async () => { await API.del(`/schedules/${b.dataset.d}`); toast('Schedule deleted', 'success'); reload(); });
  }));
}
function scheduleForm(s, onDone) {
  s = s || { time_in: '07:00', time_out: '16:00', break_minutes: 60, grace_minutes: 15, required_hours: 8, rest_days: [0], is_active: true };
  const m = modal({
    title: s.id ? 'Edit schedule' : 'New schedule',
    body: `<form id="sf" class="form-grid">
      ${field('Name', `<input name="name" required maxlength="80" value="${esc(s.name || '')}" placeholder="e.g. Night Shift (6PM-3AM)">`, { req: true, full: true })}
      ${field('Time in', `<input type="time" name="time_in" required value="${esc(s.time_in)}">`, { req: true })}
      ${field('Time out', `<input type="time" name="time_out" required value="${esc(s.time_out)}">`, { req: true, hint: 'Earlier than time in = overnight shift' })}
      ${field('Break (minutes)', `<input type="number" name="break_minutes" min="0" max="240" value="${s.break_minutes}">`, { hint: 'Deducted when 5+ hours are worked' })}
      ${field('Grace period (minutes)', `<input type="number" name="grace_minutes" min="0" max="120" value="${s.grace_minutes}">`)}
      ${field('Required working hours', `<input type="number" step="0.5" name="required_hours" min="1" max="24" value="${s.required_hours}">`, { hint: 'Hours beyond this can be overtime' })}
      <div class="field"><label>Active</label><label class="check"><input type="checkbox" name="is_active" ${s.is_active ? 'checked' : ''}> Schedule can be assigned</label></div>
      <div class="field full"><label>Rest days</label><div class="row">${DOW.map((d, i) => `<label class="check"><input type="checkbox" name="rest_days" data-array value="${i}" ${s.rest_days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div></div>
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#sf', m.el); if (!f.reportValidity()) return;
    const d = formData(f); d.rest_days = d.rest_days || [];
    if (s.id) await API.patch(`/schedules/${s.id}`, d); else await API.post('/schedules', d);
    m.close(); toast('Schedule saved', 'success'); onDone();
  }));
}

// ---------------------------------------------------------------- holidays
async function holidays(box, q) {
  const year = q.year || today().slice(0, 4);
  const rows = await API.get(`/holidays?year=${year}`);
  box.innerHTML = `<div class="card"><div class="row between mb"><div class="row"><h3>Holidays</h3><input type="number" id="yr" value="${year}" style="width:100px"></div>
    <form class="row" id="hf"><input type="date" name="holiday_date" required><input name="name" placeholder="Holiday name" required maxlength="120"><select name="type"><option value="regular">Regular holiday</option><option value="special">Special non-working</option></select><button class="btn primary">${icon('plus')} Add</button></form></div>
    <p class="small muted">Workers who work on a holiday get the holiday premium set in Settings → Payroll (regular / special multipliers). Holidays are not counted as absences.</p>
    ${table([{ label: 'Date', render: (r) => fmtDateLong(r.holiday_date) }, { label: 'Holiday', render: (r) => esc(r.name) }, { label: 'Type', render: (r) => badge(r.type === 'regular' ? 'planning' : 'on_leave', label(r.type)) },
      { label: '', render: (r) => `<button class="icon-btn" data-d="${r.id}">${icon('trash')}</button>` }], rows, { emptyTitle: `No holidays for ${year}` })}</div>`;
  $('#yr', box).addEventListener('change', (e) => holidays(box, { year: e.target.value }));
  $('#hf', box).addEventListener('submit', (e) => { e.preventDefault(); busy(e.submitter, async () => { await API.post('/holidays', formData(e.target)); toast('Holiday added', 'success'); holidays(box, { year }); }); });
  $$('[data-d]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => { await API.del(`/holidays/${b.dataset.d}`); toast('Holiday removed', 'success'); holidays(box, { year }); })));
}

// ---------------------------------------------------------------- scan log
async function scans(box, q) {
  const date = q.date || today();
  box.innerHTML = `<div class="card"><div class="filters"><input type="date" id="sd" value="${date}"><select id="sr"><option value="">All results</option><option value="time_in">TIME IN</option><option value="time_out">TIME OUT</option><option value="rejected">Rejected</option></select></div><div id="sl">${loading()}</div></div>`;
  const draw = async () => {
    const rows = await API.get(`/attendance/scan-logs?date=${$('#sd', box).value}&result=${$('#sr', box).value}`);
    $('#sl', box).innerHTML = table([
      { label: 'Time', render: (r) => fmtTime(r.created_at), cls: 'nowrap' }, { label: 'Worker', render: (r) => (r.first_name ? `${esc(r.first_name)} ${esc(r.last_name)}<div class="small muted">${esc(r.employee_code)}</div>` : '<span class="muted">Unknown</span>') },
      { label: 'Result', render: (r) => badge(r.result === 'rejected' ? 'rejected' : r.result, r.result === 'rejected' ? 'Rejected' : r.result === 'time_in' ? 'TIME IN' : 'TIME OUT') },
      { label: 'Message', render: (r) => esc(r.message) }, { label: 'Scanner', render: (r) => esc(methodLabel(r.method)) }, { label: 'Device', render: (r) => esc(r.device || '—') }, { label: 'Operator', render: (r) => esc(r.scanned_by_name || '—'), cls: 'hide-sm' },
    ], rows, { emptyTitle: 'No scans on this date' });
  };
  $('#sd', box).addEventListener('change', draw); $('#sr', box).addEventListener('change', draw);
  await draw();
}
