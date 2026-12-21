import * as API from '../api.js';
import { setQuery } from '../app.js';
import { esc, $, $$, fmtDateTime, table, icon, modal, busy, options, label, debounce, loading } from '../ui.js';

const ENTITIES = ['employee', 'attendance', 'payroll', 'payroll_item', 'cash_advance', 'leave_request', 'project', 'announcement', 'profile', 'settings', 'work_schedule', 'holiday', 'position', 'app_version', 'backup'];

export async function render(el, route) {
  const q = route.query;
  el.innerHTML = `<div class="page-head"><div><h1>Activity Logs</h1><p>Audit trail of every change: who did what, when, and to which record. Visible to the owner only.</p></div>
    <button class="btn" id="xl">${icon('download')} Export Excel</button></div>
    <div class="card"><form class="filters" id="f" onsubmit="return false">
      <input type="search" name="search" placeholder="Search description or user…" value="${esc(q.search || '')}">
      <select name="user_id"><option value="">All users</option></select>
      <select name="entity_type">${options(ENTITIES, q.entity_type, { blank: 'All record types' })}</select>
      <input type="date" name="from" value="${esc(q.from || '')}"><input type="date" name="to" value="${esc(q.to || '')}"></form>
      <div id="list">${loading()}</div></div>`;
  const f = $('#f', el);
  let page = Number(q.page) || 1, usersLoaded = false;
  const params = () => { const p = {}; for (const i of f.elements) if (i.name && i.value) p[i.name] = i.value; return p; };
  const load = async () => {
    const p = { ...params(), page };
    setQuery(p);
    const r = await API.get('/activity-logs?' + new URLSearchParams(p));
    if (!usersLoaded) { f.user_id.innerHTML = options(r.users, q.user_id, { blank: 'All users', text: (u) => u.full_name || u.username }); usersLoaded = true; }
    $('#list', el).innerHTML = table([
      { label: 'Date & time', render: (x) => fmtDateTime(x.created_at), cls: 'nowrap' },
      { label: 'User', render: (x) => esc(x.user_name || 'System') },
      { label: 'Action', render: (x) => `<code class="small">${esc(x.action)}</code>` },
      { label: 'Record', render: (x) => `${esc(label(x.entity_type))}${x.entity_id ? ` #${esc(x.entity_id)}` : ''}`, cls: 'hide-sm' },
      { label: 'Description', render: (x) => esc(x.description) },
      { label: '', render: (x) => (x.old_values || x.new_values ? `<button class="btn sm" data-d="${x.id}">Changes</button>` : '') },
    ], r.rows, { emptyTitle: 'No activity found' }) +
      `<div class="row between mt"><span class="small muted">${r.total} entr${r.total === 1 ? 'y' : 'ies'} • page ${r.page} of ${r.pages}</span>
       <div class="btn-group"><button class="btn sm" id="prev" ${r.page <= 1 ? 'disabled' : ''}>← Newer</button><button class="btn sm" id="next" ${r.page >= r.pages ? 'disabled' : ''}>Older →</button></div></div>`;
    $('#prev', el).addEventListener('click', () => { page--; load(); });
    $('#next', el).addEventListener('click', () => { page++; load(); });
    $$('[data-d]', el).forEach((b) => b.addEventListener('click', () => {
      const x = r.rows.find((y) => String(y.id) === b.dataset.d);
      const keys = [...new Set([...Object.keys(x.old_values || {}), ...Object.keys(x.new_values || {})])];
      const v = (o, k) => { const val = o ? o[k] : undefined; return val === undefined || val === null ? '<span class="muted">—</span>' : esc(typeof val === 'object' ? JSON.stringify(val) : String(val)); };
      modal({ title: 'Changes', size: 'wide', body: `<p class="small muted" style="margin-top:0">${esc(x.description)}</p>
        <div class="table-wrap"><table class="tbl compact"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>
        ${keys.map((k) => `<tr><td><b>${esc(label(k))}</b></td><td>${v(x.old_values, k)}</td><td>${v(x.new_values, k)}</td></tr>`).join('')}</tbody></table></div>
        <p class="small muted">IP: ${esc(x.ip_address || '—')}</p>` });
    }));
  };
  f.addEventListener('change', () => { page = 1; load(); });
  f.search.addEventListener('input', debounce(() => { page = 1; load(); }, 350));
  $('#xl', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download('/activity-logs/export?' + new URLSearchParams(params()))));
  await load();
}
