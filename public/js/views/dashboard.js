import * as API from '../api.js';
import { esc, peso, num, fmtTime, fmtDate, fmtDateLong, badge, person, table, statusOfAttendance, icon, empty, label, methodLabel } from '../ui.js';

let charts = [];
export async function render(el) {
  const d = await API.get('/dashboard');
  const s = d.stats;
  const stat = (v, l, ic, color, href) => `<div class="stat" ${href ? `data-href="${href}"` : ''}><div class="ic ${color}">${icon(ic)}</div><div><div class="v">${v}</div><div class="l">${esc(l)}</div></div></div>`;
  el.innerHTML = `
    <div class="page-head"><div><h1>Dashboard</h1><p>${esc(fmtDateLong(d.date))} • live attendance overview</p></div>
      <div class="btn-group"><a class="btn primary" href="#/scanner">${icon('scan')} Open Scanner</a><a class="btn" href="#/payroll">${icon('peso')} Payroll</a></div></div>
    ${(s.pending_leaves || s.pending_overtime || s.incomplete_previous) ? `<div class="alert warn mb">
      ${s.pending_leaves ? `<a href="#/leaves">${s.pending_leaves} leave request(s) waiting for approval</a>. ` : ''}
      ${s.pending_overtime ? `<a href="#/attendance?status=ot_pending&from=${d.date.slice(0, 8)}01&to=${d.date}">${s.pending_overtime} overtime record(s) need approval</a>. ` : ''}
      ${s.incomplete_previous ? `<a href="#/attendance?status=incomplete&from=${d.date.slice(0, 8)}01&to=${d.date}">${s.incomplete_previous} incomplete attendance (no TIME OUT)</a>.` : ''}</div>` : ''}
    <div class="stats">
      ${stat(s.total_workers, 'Total registered workers', 'users', 'navy', '#/employees')}
      ${stat(s.present, 'Present today', 'check', 'green', '#/attendance')}
      ${stat(s.absent, 'Absent today', 'x', 'red', '#/attendance?include_absent=1&status=absent')}
      ${stat(s.working, 'Currently working', 'hardhat', 'blue', '#/scanner')}
      ${stat(s.timed_out, 'Timed out', 'logout', 'purple', '#/attendance?status=present')}
      ${stat(s.late, 'Late today', 'clock', 'amber', '#/attendance?status=late')}
      ${stat(s.on_leave, 'On leave today', 'leave', 'purple', '#/leaves')}
      ${stat(s.assigned, 'Assigned to projects', 'building', 'orange', '#/projects')}
      ${stat(num(s.hours_today), 'Hours worked today', 'clock', 'navy')}
      ${stat(peso(s.unpaid_amount), `Unpaid salaries (${s.unpaid_salaries})`, 'wallet', 'red', '#/payroll')}
    </div>
    <div class="grid g2">
      <div class="card"><h3>Attendance — last 14 days</h3><div class="chart-box"><canvas id="ch-att"></canvas></div></div>
      <div class="card"><h3>Payroll totals (net pay)</h3><div class="chart-box"><canvas id="ch-pay"></canvas></div></div>
    </div>
    <div class="grid g2 mt">
      <div class="card flush"><h3 style="padding-bottom:10px">Today's attendance <a class="btn sm" href="#/attendance">View all</a></h3>
        ${table([
          { label: 'Worker', render: (r) => person(`${r.first_name} ${r.last_name}`, r.photo_url, r.employee_code) },
          { label: 'Position', render: (r) => esc(r.position_name || '—'), cls: 'hide-sm' },
          { label: 'Time In', render: (r) => fmtTime(r.time_in), cls: 'nowrap' },
          { label: 'Time Out', render: (r) => fmtTime(r.time_out), cls: 'nowrap' },
          { label: 'Status', render: statusOfAttendance },
        ], d.live, { emptyTitle: 'No scans yet today', emptyText: 'Workers will appear here as they scan their QR code or barcode.' })}
      </div>
      <div class="card"><h3>Workforce by project</h3><div class="chart-box"><canvas id="ch-proj"></canvas></div></div>
    </div>
    <div class="grid g2 mt">
      <div class="card"><h3>Recent scanner activity <a class="btn sm" href="#/scanner">Scanner</a></h3>
        ${d.recent_scans.length ? `<ul class="list-plain">${d.recent_scans.map((x) => `<li class="row between"><div>${person(x.first_name ? `${x.first_name} ${x.last_name}` : 'Unknown code', x.photo_url, `${fmtTime(x.created_at)} • ${methodLabel(x.method)} • ${x.device || ''}`)}</div>${badge(x.result === 'rejected' ? 'rejected' : x.result, x.result === 'rejected' ? 'Rejected' : x.result === 'time_in' ? 'TIME IN' : 'TIME OUT')}</li>`).join('')}</ul>` : empty('No scans yet')}
      </div>
      <div class="card"><h3>Recent payrolls <a class="btn sm" href="#/payroll">All payroll</a></h3>
        ${d.payrolls.length ? table([
          { label: 'Payroll', render: (r) => `<b>${esc(r.payroll_code)}</b><div class="small muted">${fmtDate(r.period_start)} – ${fmtDate(r.period_end)}</div>` },
          { label: 'Status', render: (r) => badge(r.status) },
          { label: 'Net pay', render: (r) => peso(r.total_net), cls: 'num' },
        ], [...d.payrolls].reverse()) : empty('No payroll yet', 'Generate the first payroll from the Payroll page.')}
      </div>
    </div>`;
  el.querySelectorAll('[data-href]').forEach((x) => x.addEventListener('click', () => { location.hash = x.dataset.href; }));
  drawCharts(d);
  return () => { charts.forEach((c) => c.destroy()); charts = []; };
}

function drawCharts(d) {
  if (!window.Chart) return;
  charts.forEach((c) => c.destroy()); charts = [];
  const Chart = window.Chart;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const day = (x) => new Date(x + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  charts.push(new Chart(document.getElementById('ch-att'), {
    type: 'bar',
    data: { labels: d.weekly.map((w) => day(w.day)), datasets: [
      { label: 'Present', data: d.weekly.map((w) => w.present), backgroundColor: '#14213d', borderRadius: 4 },
      { label: 'Late', data: d.weekly.map((w) => w.late), backgroundColor: '#f97316', borderRadius: 4 },
    ] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
  }));
  charts.push(new Chart(document.getElementById('ch-pay'), {
    type: 'line',
    data: { labels: d.payrolls.map((p) => p.payroll_code), datasets: [{ label: 'Net pay (₱)', data: d.payrolls.map((p) => p.total_net), borderColor: '#f97316', backgroundColor: 'rgba(249,115,22,.15)', fill: true, tension: 0.3 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => peso(c.raw) } } }, scales: { y: { beginAtZero: true, ticks: { callback: (v) => '₱' + Number(v).toLocaleString() } } } },
  }));
  const colors = ['#14213d', '#f97316', '#2563eb', '#16a34a', '#7c3aed', '#d97706', '#0891b2', '#be123c'];
  charts.push(new Chart(document.getElementById('ch-proj'), {
    type: 'doughnut',
    data: { labels: d.projects.map((p) => `${p.name} (${label(p.status)})`), datasets: [{ data: d.projects.map((p) => p.workers), backgroundColor: colors }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } } } },
  }));
}
