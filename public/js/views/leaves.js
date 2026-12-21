import * as API from '../api.js';
import { setQuery, refreshLeaveCount } from '../app.js';
import { esc, $, $$, fmtDate, fmtDateTime, badge, table, icon, modal, toast, busy, formData, options, field, label, loading, today, empty } from '../ui.js';

const LTYPES = ['sick', 'vacation', 'emergency', 'unpaid'];

export async function render(el, route) {
  const q = route.query;
  const emps = await API.get('/employees/options');
  el.innerHTML = `
    <div class="page-head"><div><h1>Leave Management</h1><p>Approve or reject leave requests. Approved paid leave is added to basic pay; unpaid leave is not paid and not counted as absence.</p></div>
      <button class="btn primary" id="add">${icon('plus')} File leave for worker</button></div>
    <div class="tabs" id="tabs"><button data-t="requests" class="active">Requests <span id="pc"></span></button><button data-t="absent">Absent today / monitoring</button></div>
    <div id="body"></div>`;
  const body = $('#body', el);
  const requests = async () => {
    body.innerHTML = `<div class="card"><div class="filters">
      <select id="st">${options(['pending', 'approved', 'rejected', 'cancelled'], q.status ?? 'pending', { blank: 'All statuses' })}</select>
      <select id="lt">${options(LTYPES, q.leave_type, { blank: 'All types' })}</select>
      <select id="e">${options(emps, q.employee_id, { blank: 'All workers', text: (e) => `${e.last_name}, ${e.first_name}` })}</select>
      <input type="date" id="f" value="${esc(q.from || '')}" title="From"><input type="date" id="to" value="${esc(q.to || '')}" title="To"></div><div id="list">${loading()}</div></div>`;
    const load = async () => {
      const p = { status: $('#st', body).value, leave_type: $('#lt', body).value, employee_id: $('#e', body).value, from: $('#f', body).value, to: $('#to', body).value };
      setQuery(p); Object.assign(q, p);
      const rows = await API.get('/leaves?' + new URLSearchParams(p));
      $('#list', body).innerHTML = table([
        { label: 'Worker', render: (r) => `<b>${esc(r.employee_name)}</b><div class="small muted">${esc(r.employee_code)}</div>` },
        { label: 'Type', render: (r) => `${esc(label(r.leave_type))}${r.status === 'approved' ? `<div class="small muted">${r.is_paid ? 'With pay' : 'Without pay'}</div>` : ''}` },
        { label: 'Dates', render: (r) => `${fmtDate(r.start_date)}${r.end_date !== r.start_date ? ' – ' + fmtDate(r.end_date) : ''}<div class="small muted">${Number(r.days)} day(s)</div>`, cls: 'nowrap' },
        { label: 'Reason', render: (r) => esc(r.reason || '—') },
        { label: 'Status', render: (r) => `${badge(r.status)}${r.reviewed_by_name ? `<div class="small muted">${esc(r.reviewed_by_name)} • ${fmtDateTime(r.reviewed_at)}</div>` : ''}${r.admin_remarks ? `<div class="small">“${esc(r.admin_remarks)}”</div>` : ''}` },
        { label: 'Filed', render: (r) => fmtDateTime(r.created_at), cls: 'hide-sm nowrap' },
        { label: '', render: (r) => (r.status === 'pending' ? `<div class="btn-group"><button class="btn sm success" data-a="${r.id}">Approve</button><button class="btn sm" data-r="${r.id}">Reject</button></div>`
          : r.status === 'approved' && r.end_date >= today() ? `<button class="btn sm" data-r="${r.id}">Cancel / reject</button>` : '') },
      ], rows, { emptyTitle: 'No leave requests', emptyText: 'Workers file leave from their portal; admins can also file on their behalf.' });
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      $$('[data-a]', body).forEach((b) => b.addEventListener('click', () => reviewModal(byId[b.dataset.a], true, load)));
      $$('[data-r]', body).forEach((b) => b.addEventListener('click', () => reviewModal(byId[b.dataset.r], false, load)));
      refreshLeaveCount();
    };
    ['#st', '#lt', '#e', '#f', '#to'].forEach((s) => $(s, body).addEventListener('change', load));
    await load();
    return load;
  };
  const absent = async () => {
    body.innerHTML = `<div class="card"><div class="filters"><input type="date" id="d" value="${today()}" max="${today()}"></div><div id="ab">${loading()}</div></div>`;
    const load = async () => {
      const r = await API.get(`/leaves/absent?date=${$('#d', body).value}`);
      $('#ab', body).innerHTML = `<div class="grid g2"><div><h3>Absent without leave (${r.absent.length})</h3>${r.absent.length ? table([
        { label: 'Worker', render: (a) => `${esc(a.name)}<div class="small muted">${esc(a.employee_code)}</div>` }, { label: 'Position', render: (a) => esc(a.position_name || '—') },
        { label: 'Project', render: (a) => esc(a.project_name || '—') }, { label: 'Contact', render: (a) => esc(a.contact_number || '—') },
      ], r.absent) : empty('Nobody absent', 'Everyone scheduled has attendance or approved leave.')}
      <p class="small muted">Today, workers whose shift has not started yet may also be listed until they scan.</p></div>
      <div><h3>On approved leave (${r.on_leave.length})</h3>${r.on_leave.length ? table([
        { label: 'Worker', render: (l) => esc(l.employee_name) }, { label: 'Type', render: (l) => `${esc(label(l.leave_type))}${l.is_paid ? ' (paid)' : ''}` },
        { label: 'Until', render: (l) => fmtDate(l.end_date) },
      ], r.on_leave) : empty('No one on leave')}</div></div>`;
    };
    $('#d', body).addEventListener('change', load);
    await load();
  };
  let reloadRequests = null;
  $$('#tabs button', el).forEach((b) => b.addEventListener('click', async () => {
    $$('#tabs button', el).forEach((x) => x.classList.toggle('active', x === b));
    if (b.dataset.t === 'absent') absent(); else reloadRequests = await requests();
  }));
  $('#add', el).addEventListener('click', () => fileModal(emps, () => reloadRequests && reloadRequests()));
  reloadRequests = await requests();
}

function reviewModal(r, approve, onDone) {
  const m = modal({
    title: `${approve ? 'Approve' : r.status === 'approved' ? 'Cancel approved' : 'Reject'} leave — ${r.employee_name}`,
    body: `<p style="margin-top:0">${esc(label(r.leave_type))} leave, ${fmtDate(r.start_date)} – ${fmtDate(r.end_date)} (${Number(r.days)} day(s)).${r.reason ? `<br><span class="muted">Reason: ${esc(r.reason)}</span>` : ''}</p>
    <form id="rf" class="form-grid">
      ${approve && r.leave_type !== 'unpaid' ? `<label class="check field full"><input type="checkbox" name="is_paid" ${r.leave_type === 'sick' || r.leave_type === 'vacation' ? 'checked' : ''}> Leave with pay (adds daily wage per leave day to payroll)</label>` : ''}
      ${field(approve ? 'Remarks (optional)' : 'Remarks (required)', `<textarea name="admin_remarks" maxlength="255" ${approve ? '' : 'required'}></textarea>`, { full: true, req: !approve })}
    </form>`,
    foot: `<button class="btn" data-close>Close</button><button class="btn ${approve ? 'success' : 'danger'}" id="ok">${approve ? 'Approve' : 'Reject'}</button>`,
  });
  $('#ok', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#rf', m.el); if (!f.reportValidity()) return;
    await API.post(`/leaves/${r.id}/${approve ? 'approve' : 'reject'}`, formData(f));
    m.close(); toast(`Leave ${approve ? 'approved' : 'rejected'}`, 'success'); onDone();
  }));
}

function fileModal(emps, onDone) {
  const m = modal({
    title: 'File leave for a worker',
    body: `<form id="lf" class="form-grid">
      ${field('Worker', `<select name="employee_id" required>${options(emps.filter((e) => !['resigned', 'terminated'].includes(e.status)), null, { blank: '— Select worker —', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` })}</select>`, { req: true, full: true })}
      ${field('Leave type', `<select name="leave_type">${options(LTYPES)}</select>`, { req: true })}
      <div></div>
      ${field('Start date', `<input type="date" name="start_date" required value="${today()}">`, { req: true })}
      ${field('End date', `<input type="date" name="end_date" required value="${today()}">`, { req: true })}
      ${field('Reason', '<textarea name="reason" maxlength="500"></textarea>', { full: true })}
      <label class="check field"><input type="checkbox" name="approve" checked> Approve immediately</label>
      <label class="check field"><input type="checkbox" name="is_paid"> With pay</label>
    </form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#lf', m.el); if (!f.reportValidity()) return;
    const d = formData(f);
    if (d.end_date < d.start_date) return toast('End date must be on or after the start date', 'error');
    await API.post('/leaves', d); m.close(); toast('Leave saved', 'success'); onDone();
  }));
}
