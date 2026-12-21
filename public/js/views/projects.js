import * as API from '../api.js';
import { navigate, setQuery } from '../app.js';
import {
  esc, $, $$, peso, num, fmtDate, badge, person, table, icon, modal, confirmDialog, toast, busy, formData, options, field, label, debounce,
  loading, empty, today, addDays, statusOfAttendance, fmtTime,
} from '../ui.js';

const STATUSES = ['planning', 'ongoing', 'on_hold', 'completed', 'cancelled'];

export async function render(el, route) {
  if (route.id) return detail(el, route.id);
  const q = route.query;
  el.innerHTML = `
    <div class="page-head"><div><h1>Projects &amp; Sites</h1><p>Construction projects, assigned workers and labor cost.</p></div>
      <div class="btn-group"><button class="btn" id="labor">${icon('report')} Labor expenses</button><button class="btn primary" id="add">${icon('plus')} New project</button></div></div>
    <div class="card"><div class="filters">
      <input type="search" id="s" placeholder="Search name, client, location…" value="${esc(q.search || '')}">
      <select id="st">${options(STATUSES, q.status, { blank: 'All statuses' })}</select></div>
      <div id="list">${loading()}</div></div>`;
  const load = async () => {
    const search = $('#s', el).value.trim(), status = $('#st', el).value;
    setQuery({ search, status });
    const rows = await API.get(`/projects?search=${encodeURIComponent(search)}&status=${status}`);
    $('#list', el).innerHTML = rows.length ? `<div class="grid g3">${rows.map((p) => `
      <div class="card project-card" data-id="${p.id}" style="cursor:pointer">
        <div class="row between"><span class="small muted">${esc(p.project_code)}</span>${badge(p.status)}</div>
        <h3 style="margin:6px 0 2px">${esc(p.name)}</h3>
        <div class="small muted">${icon('building')} ${esc(p.location)}${p.client_name ? ` • ${esc(p.client_name)}` : ''}</div>
        <div class="row mt-s small"><span><b>${p.workers}</b> worker(s)</span><span><b>${p.present_today}</b> present today</span></div>
        <div class="small muted mt-s">${p.start_date ? fmtDate(p.start_date) : 'No start date'} → ${p.expected_end_date ? fmtDate(p.expected_end_date) : '—'}${p.expected_end_date && p.expected_end_date < today() && !['completed', 'cancelled'].includes(p.status) ? ' <span class="badge red">Overdue</span>' : ''}</div>
      </div>`).join('')}</div>` : empty('No projects found', 'Create your first project to start assigning workers.', 'building');
    $$('[data-id]', el).forEach((c) => c.addEventListener('click', () => navigate(`projects/${c.dataset.id}`)));
  };
  $('#s', el).addEventListener('input', debounce(load, 300));
  $('#st', el).addEventListener('change', load);
  $('#add', el).addEventListener('click', () => projectForm(null, (p) => navigate(`projects/${p.id}`)));
  $('#labor', el).addEventListener('click', laborModal);
  await load();
}

function projectForm(p, onDone) {
  p = p || { status: 'planning' };
  const m = modal({
    title: p.id ? `Edit ${p.project_code}` : 'New project',
    body: `<form id="pf" class="form-grid">
      ${field('Project name', `<input name="name" required minlength="2" maxlength="150" value="${esc(p.name || '')}">`, { req: true, full: true })}
      ${field('Location / site address', `<input name="location" required maxlength="255" value="${esc(p.location || '')}">`, { req: true, full: true })}
      ${field('Client (optional)', `<input name="client_name" maxlength="150" value="${esc(p.client_name || '')}">`)}
      ${field('Status', `<select name="status">${options(STATUSES, p.status)}</select>`, { req: true })}
      ${field('Start date', `<input type="date" name="start_date" value="${esc(p.start_date || '')}">`)}
      ${field('Expected completion', `<input type="date" name="expected_end_date" value="${esc(p.expected_end_date || '')}">`)}
      ${field('Description', `<textarea name="description" maxlength="3000">${esc(p.description || '')}</textarea>`, { full: true })}
    </form>${p.id ? '<p class="small muted">Setting the status to Completed or Cancelled ends all active worker assignments.</p>' : ''}`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save project</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#pf', m.el); if (!f.reportValidity()) return;
    const d = formData(f);
    const r = p.id ? await API.patch(`/projects/${p.id}`, d) : await API.post('/projects', d);
    m.close(); toast('Project saved', 'success'); onDone(r);
  }));
}

async function laborModal() {
  const t = today();
  const m = modal({ title: 'Project labor expenses', size: 'wide', body: `<div class="filters"><input type="date" id="lf" value="${t.slice(0, 8)}01"><input type="date" id="lt" value="${t}">
    <button class="btn sm" id="lp">${icon('print')} PDF</button><button class="btn sm" id="lx">${icon('download')} Excel</button></div><div id="lb">${loading()}</div>` });
  const qs = () => `from=${$('#lf', m.el).value}&to=${$('#lt', m.el).value}`;
  const draw = async () => {
    const r = await API.get('/projects/labor-summary?' + qs());
    const tot = r.rows.reduce((s, x) => s + x.total, 0);
    $('#lb', m.el).innerHTML = `<p class="small muted">Estimated from approved attendance × wage rates (incl. holiday premiums and approved OT). Allowances and deductions are not included.</p>` + table([
      { label: 'Project', render: (x) => `<b>${esc(x.project)}</b><div class="small muted">${esc(x.project_code)}</div>` }, { label: 'Workers', render: (x) => x.workers, cls: 'num' },
      { label: 'Man-days', render: (x) => num(x.days), cls: 'num' }, { label: 'Hours', render: (x) => num(x.hours), cls: 'num' }, { label: 'OT hrs', render: (x) => num(x.ot_hours), cls: 'num' },
      { label: 'Basic', render: (x) => peso(x.basic), cls: 'num' }, { label: 'OT pay', render: (x) => peso(x.ot_pay), cls: 'num' }, { label: 'Total labor', render: (x) => `<b>${peso(x.total)}</b>`, cls: 'num' },
    ], r.rows, { emptyTitle: 'No project attendance in this period', foot: r.rows.length ? `<tr><td colspan="7">TOTAL</td><td class="num">${peso(tot)}</td></tr>` : '' });
  };
  ['#lf', '#lt'].forEach((s) => $(s, m.el).addEventListener('change', draw));
  $('#lp', m.el).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf('/reports/project_labor?format=pdf&' + qs())));
  $('#lx', m.el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download('/reports/project_labor?format=xlsx&' + qs())));
  draw();
}

async function detail(el, id) {
  const p = await API.get(`/projects/${id}`);
  const active = p.workers.filter((w) => w.is_active);
  const past = p.workers.filter((w) => !w.is_active);
  const closed = ['completed', 'cancelled'].includes(p.status);
  el.innerHTML = `
    <div class="page-head"><div><a href="#/projects" class="small">← All projects</a><h1>${esc(p.name)} ${badge(p.status)}</h1>
      <p>${esc(p.project_code)} • ${esc(p.location)}${p.client_name ? ` • Client: ${esc(p.client_name)}` : ''}</p></div>
      <div class="btn-group"><button class="btn" id="edit">${icon('edit')} Edit</button>${!closed ? `<button class="btn primary" id="assign">${icon('plus')} Assign / transfer workers</button>` : ''}<button class="icon-btn" id="del" title="Delete">${icon('trash')}</button></div></div>
    <div class="stats">
      <div class="stat"><div class="ic blue">${icon('users')}</div><div><div class="v">${active.length}</div><div class="l">Active workers</div></div></div>
      <div class="stat"><div class="ic navy">${icon('calendar')}</div><div><div class="v">${num(p.totals.man_days)}</div><div class="l">Man-days worked</div></div></div>
      <div class="stat"><div class="ic purple">${icon('clock')}</div><div><div class="v">${num(p.totals.hours)}</div><div class="l">Total hours (${num(p.totals.ot_hours)} OT)</div></div></div>
      <div class="stat"><div class="ic orange">${icon('peso')}</div><div><div class="v">${peso(p.labor_cost)}</div><div class="l">Estimated labor expense</div></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>Project details</h3><dl class="kv">
        <dt>Start date</dt><dd>${fmtDate(p.start_date)}</dd><dt>Expected completion</dt><dd>${fmtDate(p.expected_end_date)}</dd>
        <dt>Workers ever assigned</dt><dd>${p.totals.workers_ever}</dd><dt>Description</dt><dd style="white-space:pre-wrap">${esc(p.description || '—')}</dd></dl></div>
      <div class="card"><h3>Workforce summary</h3>${p.workforce_by_position.length ? `<div class="chart-box" style="height:220px"><canvas id="ch-pos"></canvas></div>` : empty('No active workers')}</div>
    </div>
    <div class="tabs mt" id="ptabs"><button class="active" data-t="workers">Assigned workers</button><button data-t="attendance">Project attendance</button><button data-t="labor">Labor expenses by worker</button><button data-t="past">Assignment history</button></div>
    <div class="card" id="pbody"></div>`;
  $('#edit', el).addEventListener('click', () => projectForm(p, () => detail(el, id)));
  $('#assign', el)?.addEventListener('click', () => assignModal(p, () => detail(el, id)));
  $('#del', el).addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete project "${p.name}"? Projects with attendance cannot be deleted — mark them Completed instead.`, { danger: true, ok: 'Delete' }))) return;
    busy(null, async () => { await API.del(`/projects/${id}`); toast('Project deleted', 'success'); navigate('projects'); });
  });
  if (p.workforce_by_position.length && window.Chart) {
    const ch = new window.Chart($('#ch-pos', el), { type: 'doughnut', data: { labels: p.workforce_by_position.map((x) => x.position), datasets: [{ data: p.workforce_by_position.map((x) => x.n), backgroundColor: ['#1e3a5f', '#f97316', '#3b82f6', '#22c55e', '#a855f7', '#eab308', '#ef4444', '#64748b'] }] }, options: { maintainAspectRatio: false, plugins: { legend: { position: 'right' } } } });
    el._cleanup = () => ch.destroy();
  }
  const body = $('#pbody', el);
  const tabs = {
    workers: () => {
      body.innerHTML = table([
        { label: 'Worker', render: (w) => person(`${w.first_name} ${w.last_name}`, w.photo_url, w.employee_code) }, { label: 'Position', render: (w) => esc(w.position_name || '—') },
        { label: 'Role on site', render: (w) => esc(w.role || '—') }, { label: 'Since', render: (w) => fmtDate(w.start_date) }, { label: 'Status', render: (w) => badge(w.employee_status) },
        { label: 'Rate', render: (w) => (w.salary_type === 'hourly' ? `${peso(w.hourly_rate)}/hr` : `${peso(w.daily_wage)}/day`), cls: 'num' },
        { label: '', render: (w) => `<a class="btn sm" href="#/employees/${w.employee_id}">Profile</a> <button class="btn sm" data-end="${w.id}">Remove</button>` },
      ], active, { emptyTitle: 'No workers assigned', emptyText: closed ? '' : 'Click "Assign / transfer workers".' });
      $$('[data-end]', body).forEach((b) => b.addEventListener('click', async () => {
        if (!(await confirmDialog('Remove this worker from the project? Their past attendance stays.', { ok: 'Remove' }))) return;
        busy(b, async () => { await API.post(`/projects/assignments/${b.dataset.end}/end`); toast('Worker removed from project', 'success'); detail(el, id); });
      }));
    },
    attendance: async () => {
      const t = today();
      body.innerHTML = `<div class="filters"><input type="date" id="af" value="${addDays(t, -6)}"><input type="date" id="at" value="${t}">
        <a class="btn sm" id="aopen">Open in attendance</a></div><div id="al">${loading()}</div>`;
      const draw = async () => {
        const from = $('#af', body).value, to = $('#at', body).value;
        $('#aopen', body).href = `#/attendance?tab=daily&project_id=${id}&from=${from}&to=${to}`;
        const r = await API.get(`/projects/${id}/attendance?from=${from}&to=${to}`);
        $('#al', body).innerHTML = table([
          { label: 'Date', render: (x) => fmtDate(x.work_date) }, { label: 'Worker', render: (x) => `${esc(x.first_name)} ${esc(x.last_name)}<div class="small muted">${esc(x.employee_code)}</div>` },
          { label: 'Position', render: (x) => esc(x.position_name || '—') }, { label: 'In', render: (x) => fmtTime(x.time_in) }, { label: 'Out', render: (x) => fmtTime(x.time_out) },
          { label: 'Hours', render: (x) => num(x.total_hours), cls: 'num' }, { label: 'Status', render: statusOfAttendance },
        ], r.rows, { emptyTitle: 'No attendance on this project for the selected dates' });
      };
      ['#af', '#at'].forEach((s) => $(s, body).addEventListener('change', draw));
      draw();
    },
    labor: () => {
      const tot = p.labor_by_worker.reduce((s, x) => s + x.total, 0);
      body.innerHTML = `<p class="small muted">From project start (${fmtDate(p.start_date)}) to today. Estimated from attendance × wage (incl. approved OT and holiday premiums).</p>` + table([
        { label: 'Worker', render: (x) => `${esc(x.name)}<div class="small muted">${esc(x.employee_code)}</div>` }, { label: 'Position', render: (x) => esc(x.position) },
        { label: 'Days', render: (x) => num(x.days), cls: 'num' }, { label: 'Hours', render: (x) => num(x.hours), cls: 'num' }, { label: 'OT hrs', render: (x) => num(x.ot_hours), cls: 'num' },
        { label: 'Basic', render: (x) => peso(x.basic), cls: 'num' }, { label: 'OT pay', render: (x) => peso(x.ot_pay), cls: 'num' }, { label: 'Total', render: (x) => `<b>${peso(x.total)}</b>`, cls: 'num' },
      ], p.labor_by_worker, { emptyTitle: 'No labor recorded yet', foot: p.labor_by_worker.length ? `<tr><td colspan="7">TOTAL</td><td class="num">${peso(tot)}</td></tr>` : '' });
    },
    past: () => {
      body.innerHTML = table([
        { label: 'Worker', render: (w) => `${esc(w.first_name)} ${esc(w.last_name)} <span class="small muted">${esc(w.employee_code)}</span>` }, { label: 'Role', render: (w) => esc(w.role || '—') },
        { label: 'From', render: (w) => fmtDate(w.start_date) }, { label: 'To', render: (w) => fmtDate(w.end_date) },
      ], past, { emptyTitle: 'No past assignments' });
    },
  };
  $$('#ptabs button', el).forEach((b) => b.addEventListener('click', () => { $$('#ptabs button', el).forEach((x) => x.classList.toggle('active', x === b)); tabs[b.dataset.t](); }));
  tabs.workers();
  return () => el._cleanup && el._cleanup();
}

async function assignModal(p, onDone) {
  const emps = await API.get('/employees?status=active');
  const m = modal({
    title: `Assign workers to ${p.name}`, size: 'wide',
    body: `<p class="small muted" style="margin-top:0">A worker can be active on one project at a time. Selecting a worker who is on another project <b>transfers</b> them (the old assignment ends the day before the start date).</p>
      <div class="form-grid"><div class="field"><label>Start date</label><input type="date" id="sd" value="${today()}"></div><div class="field"><label>Role on site (optional)</label><input id="role" maxlength="80" placeholder="e.g. Foreman, Lead mason"></div></div>
      <div class="filters mt-s"><input type="search" id="q" placeholder="Search workers…"><label class="check"><input type="checkbox" id="unassigned"> Only unassigned</label></div>
      <div class="table-wrap" style="max-height:340px"><table class="tbl"><thead><tr><th><input type="checkbox" id="all"></th><th>Worker</th><th>Position</th><th>Current project</th></tr></thead><tbody id="eb"></tbody></table></div>
      <div class="small muted mt-s" id="cnt">0 selected</div>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Assign selected</button>',
  });
  const sel = new Set();
  const draw = () => {
    const q = $('#q', m.el).value.toLowerCase(), un = $('#unassigned', m.el).checked;
    const list = emps.filter((e) => String(e.project_id) !== String(p.id) && (!un || !e.project_id) && (!q || `${e.first_name} ${e.last_name} ${e.employee_code}`.toLowerCase().includes(q)));
    $('#eb', m.el).innerHTML = list.map((e) => `<tr><td><input type="checkbox" value="${e.id}" ${sel.has(e.id) ? 'checked' : ''}></td><td>${esc(e.last_name)}, ${esc(e.first_name)} <span class="small muted">${esc(e.employee_code)}</span></td><td>${esc(e.position_name || '—')}</td><td>${e.project_name ? `<span class="badge orange">${esc(e.project_name)}</span>` : '<span class="muted">Unassigned</span>'}</td></tr>`).join('') || `<tr><td colspan="4">${empty('No workers to show')}</td></tr>`;
    $$('#eb input', m.el).forEach((c) => c.addEventListener('change', () => { c.checked ? sel.add(Number(c.value)) : sel.delete(Number(c.value)); $('#cnt', m.el).textContent = `${sel.size} selected`; }));
  };
  $('#q', m.el).addEventListener('input', draw); $('#unassigned', m.el).addEventListener('change', draw);
  $('#all', m.el).addEventListener('change', (e) => { $$('#eb input', m.el).forEach((c) => { c.checked = e.target.checked; c.dispatchEvent(new Event('change')); }); });
  draw();
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!sel.size) return toast('Select at least one worker', 'error');
    const r = await API.post(`/projects/${p.id}/assign`, { employee_ids: [...sel], role: $('#role', m.el).value || null, start_date: $('#sd', m.el).value });
    m.close(); toast(`${r.assigned} worker(s) assigned${r.transferred ? `, ${r.transferred} transferred` : ''}`, 'success'); onDone();
  }));
}
