import * as API from '../api.js';
import { navigate, setQuery } from '../app.js';
import {
  esc, $, $$, peso, num, fmtDate, fmtDateTime, badge, table, icon, modal, confirmDialog, askReason, toast, toastError, busy, formData, options, field, label,
  loading, empty, today,
} from '../ui.js';

const TYPES = [['weekly', 'Weekly'], ['semi_monthly', 'Semi-monthly (1–15, 16–end)'], ['monthly', 'Monthly'], ['daily', 'Daily'], ['custom', 'Custom dates']];
const METHODS = [['cash', 'Cash'], ['gcash', 'GCash'], ['bank_transfer', 'Bank Transfer'], ['other', 'Other']];
const methodText = (m) => (METHODS.find((x) => x[0] === m) || [m, label(m)])[1];

export async function render(el, route) {
  if (route.id) return detail(el, route.id);
  const q = route.query;
  const year = q.year || today().slice(0, 4);
  el.innerHTML = `
    <div class="page-head"><div><h1>Payroll</h1><p>Basic pay = wage × paid days worked. Net pay = basic + OT + allowances + bonuses − deductions.</p></div>
      <div class="btn-group"><button class="btn primary" id="gen">${icon('plus')} Generate payroll</button></div></div>
    <div class="card"><div class="filters">
      <select id="st">${options(['draft', 'approved', 'paid'], q.status, { blank: 'All statuses' })}</select>
      <input type="number" id="yr" value="${esc(year)}" min="2000" max="2100" style="width:100px"></div>
      <div id="list">${loading()}</div></div>`;
  const load = async () => {
    const status = $('#st', el).value, yr = $('#yr', el).value;
    setQuery({ status, year: yr });
    const rows = await API.get(`/payroll?status=${status}&year=${yr}`);
    $('#list', el).innerHTML = table([
      { label: 'Payroll', render: (p) => `<a href="#/payroll/${p.id}"><b>${esc(p.payroll_code)}</b></a><div class="small muted">${esc(label(p.period_type))}${p.project_name ? ' • ' + esc(p.project_name) : ''}</div>` },
      { label: 'Period', render: (p) => `${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}`, cls: 'nowrap' },
      { label: 'Pay date', render: (p) => fmtDate(p.pay_date), cls: 'hide-sm' },
      { label: 'Workers', render: (p) => `${p.workers}${p.status !== 'draft' ? `<div class="small muted">${p.paid_workers} paid</div>` : ''}`, cls: 'num' },
      { label: 'Gross', render: (p) => peso(p.total_gross), cls: 'num hide-sm' },
      { label: 'Deductions', render: (p) => peso(p.total_deductions), cls: 'num hide-sm' },
      { label: 'Net pay', render: (p) => `<b>${peso(p.total_net)}</b>`, cls: 'num' },
      { label: 'Status', render: (p) => badge(p.status) },
      { label: '', render: (p) => `<a class="btn sm" href="#/payroll/${p.id}">Open</a>` },
    ], rows, { emptyTitle: 'No payroll yet', emptyText: 'Click "Generate payroll" to compute salaries from attendance.' });
  };
  $('#st', el).addEventListener('change', load); $('#yr', el).addEventListener('change', load);
  $('#gen', el).addEventListener('click', () => generateModal());
  await load();
}

async function generateModal() {
  const [projects, sug] = await Promise.all([API.get('/projects/options'), API.get('/payroll/suggest')]);
  const m = modal({
    title: 'Generate payroll', size: 'wide',
    body: `<form id="gf" class="form-grid g3">
      ${field('Period type', `<select name="period_type">${TYPES.map(([v, t]) => `<option value="${v}" ${v === sug.type ? 'selected' : ''}>${t}</option>`).join('')}</select>`, { req: true })}
      ${field('Period start', `<input type="date" name="period_start" required value="${sug.start}">`, { req: true })}
      ${field('Period end', `<input type="date" name="period_end" required value="${sug.end}">`, { req: true })}
      ${field('Pay date', '<input type="date" name="pay_date">')}
      ${field('Project (optional label)', `<select name="project_id">${options(projects, null, { blank: 'All projects', text: (p) => p.name })}</select>`, { hint: 'For reference only — all selected workers are included' })}
      ${field('Notes', '<input name="notes" maxlength="500">')}
    </form>
    <div class="row between mt"><h3 style="margin:0">Workers to include</h3><label class="check"><input type="checkbox" id="all" checked> Select all eligible</label></div>
    <div id="prev" class="mt-s">${loading()}</div>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Generate payroll</button>',
  });
  const f = $('#gf', m.el);
  let rows = [];
  const preview = async () => {
    if (!f.period_start.value || !f.period_end.value) return;
    $('#prev', m.el).innerHTML = loading();
    try { rows = await API.post('/payroll/preview', { period_start: f.period_start.value, period_end: f.period_end.value }); } catch (e) { $('#prev', m.el).innerHTML = `<div class="alert error">${esc(e.message)}</div>`; return; }
    const warn = rows.filter((r) => !r.existing_payroll && (r.incomplete_days || r.pending_ot));
    $('#prev', m.el).innerHTML = (warn.length ? `<div class="alert warn mb">${warn.length} worker(s) have incomplete attendance (no TIME OUT — not paid) or overtime waiting for approval. Fix these in <a href="#/attendance?tab=daily&from=${f.period_start.value}&to=${f.period_end.value}" data-close>Attendance</a> first if needed.</div>` : '') +
      `<div class="table-wrap" style="max-height:300px"><table class="tbl"><thead><tr><th></th><th>Worker</th><th class="num">Completed days</th><th class="num">Incomplete</th><th class="num">OT pending</th><th>Note</th></tr></thead><tbody>${rows.map((r) => `
      <tr class="${r.existing_payroll ? 'muted' : ''}"><td><input type="checkbox" value="${r.id}" ${r.existing_payroll ? 'disabled' : r.completed_days ? 'checked' : ''}></td><td>${esc(r.last_name)}, ${esc(r.first_name)} <span class="small muted">${esc(r.employee_code)}</span></td>
      <td class="num">${r.completed_days}</td><td class="num">${r.incomplete_days ? `<span class="text-red">${r.incomplete_days}</span>` : 0}</td><td class="num">${r.pending_ot ? `<span class="text-amber">${r.pending_ot}</span>` : 0}</td>
      <td class="small">${r.existing_payroll ? `Already in ${esc(r.existing_payroll)} (duplicate prevented)` : !r.completed_days ? 'No completed attendance (paid leave may still apply)' : ''}</td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-close]', $('#prev', m.el)).forEach((a) => a.addEventListener('click', () => m.close()));
  };
  f.period_type.addEventListener('change', async () => {
    if (f.period_type.value === 'custom') return;
    const s = await API.get(`/payroll/suggest?type=${f.period_type.value}&date=${f.period_start.value || today()}`);
    f.period_start.value = s.start; f.period_end.value = s.end; preview();
  });
  f.period_start.addEventListener('change', preview); f.period_end.addEventListener('change', preview);
  $('#all', m.el).addEventListener('change', (e) => $$('#prev input[type=checkbox]:not(:disabled)', m.el).forEach((c) => { c.checked = e.target.checked; }));
  $('#go', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    if (!f.reportValidity()) return;
    const ids = $$('#prev input[type=checkbox]:checked', m.el).map((c) => Number(c.value));
    if (!ids.length) return toast('Select at least one worker', 'error');
    try {
      const r = await API.post('/payroll/generate', { ...formData(f), employee_ids: ids });
      m.close();
      toast(`Payroll ${r.payroll.payroll_code} generated`, 'success');
      if (r.skipped.length) toast(`${r.skipped.length} worker(s) skipped: ${r.skipped.slice(0, 3).map((s) => `${s.name} (${s.reason})`).join('; ')}`, 'info', 8000);
      navigate(`payroll/${r.payroll.id}`);
    } catch (err) {
      const sk = err.data && err.data.details && err.data.details.skipped;
      if (sk) toast(`${err.message} ${sk.slice(0, 3).map((s) => `${s.name}: ${s.reason}`).join('; ')}`, 'error', 8000); else throw err;
    }
  }));
  preview();
}

async function detail(el, id) {
  const p = await API.get(`/payroll/${id}`);
  const draft = p.status === 'draft';
  const unpaid = p.items.filter((i) => i.payment_status !== 'paid');
  el.innerHTML = `
    <div class="page-head"><div><a href="#/payroll" class="small">← All payroll</a><h1>${esc(p.payroll_code)} ${badge(p.status)}</h1>
      <p>${esc(label(p.period_type))} payroll • ${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}${p.pay_date ? ` • Pay date ${fmtDate(p.pay_date)}` : ''}${p.project_name ? ` • ${esc(p.project_name)}` : ''}</p>
      <p class="small muted">Created by ${esc(p.created_by_name || '—')} on ${fmtDateTime(p.created_at)}${p.approved_at ? ` • Approved by ${esc(p.approved_by_name || '—')} on ${fmtDateTime(p.approved_at)}` : ''}</p></div>
      <div class="btn-group">
        ${draft ? `<button class="btn" id="recalc">${icon('refresh')} Recalculate</button><button class="btn success" id="approve">${icon('check')} Approve</button><button class="icon-btn" id="del" title="Delete draft">${icon('trash')}</button>` : ''}
        ${p.status === 'approved' && unpaid.length ? `<button class="btn primary" id="payall">${icon('wallet')} Mark all as paid</button>` : ''}
        ${p.status === 'approved' && unpaid.length === p.items.length ? `<button class="btn" id="revert">Revert to draft</button>` : ''}
        <button class="btn" id="slips">${icon('print')} Payslips</button><button class="btn" id="xl">${icon('download')} Excel</button><button class="btn" id="pdf">PDF</button></div></div>
    ${draft ? '<div class="alert info mb">This payroll is a <b>draft</b>: recalculate after attendance corrections, add bonuses/deductions, then approve. Approval locks the attendance in this period and deducts cash-advance installments.</div>' : ''}
    <div class="stats">
      <div class="stat"><div class="ic navy">${icon('users')}</div><div><div class="v">${p.items.length}</div><div class="l">Workers</div></div></div>
      <div class="stat"><div class="ic blue">${icon('peso')}</div><div><div class="v">${peso(p.total_gross)}</div><div class="l">Gross pay</div></div></div>
      <div class="stat"><div class="ic red">${icon('wallet')}</div><div><div class="v">${peso(p.total_deductions)}</div><div class="l">Deductions</div></div></div>
      <div class="stat"><div class="ic green">${icon('check')}</div><div><div class="v">${peso(p.total_net)}</div><div class="l">Net pay (${p.items.length - unpaid.length}/${p.items.length} paid)</div></div></div>
    </div>
    <div class="card flush">${table([
      { label: 'Worker', render: (i) => `<b>${esc(i.employee_name)}</b><div class="small muted">${esc(i.employee_code)} • ${esc(i.position_name || '—')}</div>` },
      { label: 'Rate', render: (i) => (i.salary_type === 'hourly' ? `${peso(i.hourly_rate)}/hr` : `${peso(i.daily_wage)}/day`), cls: 'num hide-sm' },
      { label: 'Days', render: (i) => `${num(i.days_worked)}${i.paid_leave_days ? `<div class="small muted">+${num(i.paid_leave_days)} leave</div>` : ''}${i.absent_days ? `<div class="small text-red">${num(i.absent_days)} absent</div>` : ''}`, cls: 'num' },
      { label: 'OT hrs', render: (i) => num(i.overtime_hours), cls: 'num hide-sm' },
      { label: 'Basic', render: (i) => peso(Number(i.basic_pay) + Number(i.holiday_pay)), cls: 'num' },
      { label: 'OT pay', render: (i) => peso(i.overtime_pay), cls: 'num hide-sm' },
      { label: 'Allow. + bonus', render: (i) => peso(Number(i.allowances) + Number(i.bonuses) + Number(i.other_earnings)), cls: 'num hide-sm' },
      { label: 'Gross', render: (i) => peso(i.gross_pay), cls: 'num' },
      { label: 'Deductions', render: (i) => peso(i.total_deductions), cls: 'num' },
      { label: 'Net pay', render: (i) => `<b>${peso(i.net_pay)}</b>`, cls: 'num' },
      { label: 'Payment', render: (i) => (i.payment_status === 'paid' ? `${badge('paid')}<div class="small muted">${fmtDate(i.payment_date)} • ${esc(methodText(i.payment_method))}</div>` : badge('unpaid')) },
      { label: '', render: (i) => `<button class="btn sm" data-item="${i.id}">Details</button>` },
    ], p.items, { emptyTitle: 'No workers in this payroll',
      foot: `<tr><td colspan="7">TOTAL</td><td class="num">${peso(p.total_gross)}</td><td class="num">${peso(p.total_deductions)}</td><td class="num">${peso(p.total_net)}</td><td colspan="2"></td></tr>` })}</div>`;
  const reload = () => detail(el, id);
  $$('[data-item]', el).forEach((b) => b.addEventListener('click', () => itemModal(p, p.items.find((i) => String(i.id) === b.dataset.item), reload)));
  $('#slips', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/payroll/${id}/payslips.pdf`)));
  $('#xl', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/payroll/${id}/export?format=xlsx`)));
  $('#pdf', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/payroll/${id}/export?format=pdf`)));
  $('#recalc', el)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { await API.post(`/payroll/${id}/recalculate`); toast('Payroll recalculated from current attendance', 'success'); reload(); }));
  $('#approve', el)?.addEventListener('click', async (e) => {
    if (!(await confirmDialog(`Approve ${p.payroll_code}? Attendance in ${fmtDate(p.period_start)} – ${fmtDate(p.period_end)} will be locked for these workers and cash-advance installments will be recorded.`, { ok: 'Approve payroll' }))) return;
    busy(e.target, async () => { await API.post(`/payroll/${id}/approve`); toast('Payroll approved', 'success'); reload(); });
  });
  $('#revert', el)?.addEventListener('click', async () => {
    const reason = await askReason('Why revert this payroll to draft? Cash-advance deductions will be reversed and attendance unlocked.', { title: 'Revert to draft', ok: 'Revert' });
    if (reason) busy(null, async () => { await API.post(`/payroll/${id}/revert`, { reason }); toast('Payroll reverted to draft', 'success'); reload(); });
  });
  $('#del', el)?.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete draft payroll ${p.payroll_code}? Workers can then be included in a new payroll for this period.`, { danger: true, ok: 'Delete' }))) return;
    busy(null, async () => { await API.del(`/payroll/${id}`); toast('Draft payroll deleted', 'success'); navigate('payroll'); });
  });
  $('#payall', el)?.addEventListener('click', () => paymentModal(`Mark ${unpaid.length} unpaid worker(s) as paid (${peso(unpaid.reduce((s, i) => s + Number(i.net_pay), 0))})`, async (d) => {
    const r = await API.post(`/payroll/${id}/pay-all`, d); toast(`${r.updated} payment(s) recorded`, 'success'); reload();
  }));
}

function paymentModal(title, onSave) {
  const m = modal({
    title,
    body: `<form id="pm" class="form-grid">
      ${field('Payment date', `<input type="date" name="payment_date" required value="${today()}" max="${today()}">`, { req: true })}
      ${field('Payment method', `<select name="payment_method">${METHODS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`, { req: true })}
      ${field('Reference no.', '<input name="payment_reference" maxlength="100" placeholder="GCash / bank reference (optional for cash)">', { full: true })}
      ${field('Notes', '<input name="payment_notes" maxlength="255">', { full: true })}</form>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save payment</button>',
  });
  $('#ok', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#pm', m.el); if (!f.reportValidity()) return;
    const d = formData(f);
    if (['gcash', 'bank_transfer'].includes(d.payment_method) && !d.payment_reference) return toast('Enter the reference number for GCash / bank transfers', 'error');
    await onSave(d); m.close();
  }));
}

function itemModal(p, i, onDone) {
  const draft = p.status === 'draft';
  const line = (l, v, cls = '') => (Number(v) ? `<tr class="${cls}"><td>${esc(l)}</td><td class="num">${peso(v)}</td></tr>` : '');
  const m = modal({
    title: `${i.employee_name} — ${p.payroll_code}`, size: 'wide',
    body: `<div class="grid g2">
      <div><h4>Attendance summary</h4><dl class="kv">
        <dt>Rate</dt><dd>${i.salary_type === 'hourly' ? `${peso(i.hourly_rate)} per hour` : `${peso(i.daily_wage)} per day`}</dd>
        <dt>Paid days worked</dt><dd>${num(i.days_worked)}</dd><dt>Regular hours</dt><dd>${num(i.regular_hours)}</dd>
        <dt>Approved OT</dt><dd>${num(i.overtime_hours)} hrs × ${num(i.overtime_multiplier)}</dd>
        <dt>Paid leave days</dt><dd>${num(i.paid_leave_days)}</dd><dt>Unpaid leave days</dt><dd>${num(i.unpaid_leave_days)}</dd>
        <dt>Absences</dt><dd>${num(i.absent_days)} <span class="small muted">(not paid — not deducted again)</span></dd>
        <dt>Holidays worked</dt><dd>${num(i.holiday_days)}</dd><dt>Late / undertime</dt><dd>${i.late_minutes} / ${i.undertime_minutes} min</dd></dl></div>
      <div><h4>Computation</h4><table class="tbl compact"><tbody>
        ${line('Basic pay', i.basic_pay)}${line('Holiday premium', i.holiday_pay)}${line('Overtime pay', i.overtime_pay)}${line('Allowances', i.allowances)}${line('Bonuses', i.bonuses)}${line('Other earnings', i.other_earnings)}
        <tr class="strong"><td>GROSS PAY</td><td class="num">${peso(i.gross_pay)}</td></tr>
        ${line(i.deduction_label || 'Standard deductions', i.standard_deductions)}${line('Late / undertime', i.late_undertime_deduction)}
        ${(i.cash_advance_breakdown || []).map((c) => line(`${label(c.type)}: ${c.description || ''}`.slice(0, 40), c.amount)).join('')}
        ${line('Other deductions (adjustments)', i.adjustment_deductions)}
        <tr class="strong"><td>TOTAL DEDUCTIONS</td><td class="num">${peso(i.total_deductions)}</td></tr>
        <tr class="strong big"><td>NET PAY</td><td class="num">${peso(i.net_pay)}</td></tr></tbody></table></div></div>
      <h4 class="mt">Manual adjustments</h4>
      ${i.adjustments.length ? `<table class="tbl compact"><tbody>${i.adjustments.map((a) => `<tr><td>${badge(a.type === 'deduction' ? 'unpaid' : 'paid', label(a.type))}</td><td>${esc(a.description)}</td><td class="num">${a.type === 'deduction' ? '−' : '+'}${peso(a.amount)}</td><td>${draft ? `<button class="icon-btn" data-rm="${a.id}">${icon('trash')}</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="small muted">No adjustments.</p>'}
      ${draft ? `<form id="adj" class="row mt-s"><select name="type"><option value="bonus">Bonus</option><option value="allowance">Allowance</option><option value="other_earning">Other earning</option><option value="deduction">Deduction</option></select>
        <input name="description" required maxlength="120" placeholder="Description (e.g. Safety bonus, Damaged tool)" style="flex:1;min-width:180px"><input type="number" name="amount" step="0.01" min="0.01" required placeholder="Amount ₱" style="width:120px"><button class="btn">${icon('plus')} Add</button></form>` : '<p class="small muted">Adjustments can only be changed while the payroll is a draft.</p>'}
      <h4 class="mt">Payment</h4>
      ${i.payment_status === 'paid' ? `<div class="alert success">Paid on ${fmtDate(i.payment_date)} via ${esc(methodText(i.payment_method))}${i.payment_reference ? ` • Ref ${esc(i.payment_reference)}` : ''}${i.paid_by_name ? ` • recorded by ${esc(i.paid_by_name)}` : ''}${i.payment_notes ? `<br>${esc(i.payment_notes)}` : ''}</div>`
        : `<div class="alert ${draft ? 'info' : 'warn'}">${draft ? 'Approve the payroll before recording payment.' : 'Not yet paid.'}</div>`}`,
    foot: `<button class="btn" id="slip">${icon('print')} Payslip</button>${draft ? `<button class="btn danger" id="rmitem">Remove from payroll</button>` : ''}
      ${p.status !== 'draft' && i.payment_status !== 'paid' ? `<button class="btn primary" id="pay">${icon('wallet')} Mark as paid</button>` : ''}
      ${i.payment_status === 'paid' ? `<button class="btn" id="unpay">Mark as unpaid</button>` : ''}<button class="btn" data-close>Close</button>`,
  });
  const after = () => { m.close(); onDone(); };
  $('#slip', m.el).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/payroll/items/${i.id}/payslip.pdf`)));
  $('#adj', m.el)?.addEventListener('submit', (e) => { e.preventDefault(); if (!e.target.reportValidity()) return; busy(e.submitter, async () => { await API.post(`/payroll/items/${i.id}/adjustments`, formData(e.target)); toast('Adjustment added and pay recomputed', 'success'); after(); }); });
  $$('[data-rm]', m.el).forEach((b) => b.addEventListener('click', () => busy(b, async () => { await API.del(`/payroll/adjustments/${b.dataset.rm}`); toast('Adjustment removed', 'success'); after(); })));
  $('#rmitem', m.el)?.addEventListener('click', async () => {
    if (!(await confirmDialog(`Remove ${i.employee_name} from this draft payroll?`, { danger: true, ok: 'Remove' }))) return;
    busy(null, async () => { await API.del(`/payroll/items/${i.id}`); toast('Worker removed from payroll', 'success'); after(); });
  });
  $('#pay', m.el)?.addEventListener('click', () => paymentModal(`Pay ${i.employee_name} — ${peso(i.net_pay)}`, async (d) => { await API.post(`/payroll/items/${i.id}/payment`, { ...d, payment_status: 'paid' }); toast('Payment recorded', 'success'); after(); }));
  $('#unpay', m.el)?.addEventListener('click', async () => {
    const reason = await askReason('Why mark this salary as unpaid?', { title: 'Mark as unpaid', ok: 'Mark unpaid' });
    if (reason) busy(null, async () => { await API.post(`/payroll/items/${i.id}/payment`, { payment_status: 'unpaid', payment_notes: reason }); toast('Marked as unpaid', 'success'); after(); });
  });
}
