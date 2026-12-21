import * as API from '../api.js';
import { setQuery } from '../app.js';
import { esc, $, $$, peso, fmtDate, fmtDateTime, badge, table, icon, modal, askReason, toast, busy, formData, options, field, label, debounce, loading, today } from '../ui.js';

const TYPES = [['cash_advance', 'Cash advance'], ['loan', 'Loan'], ['equipment', 'Equipment / tool deduction'], ['salary_deduction', 'Salary deduction'], ['other', 'Other deduction']];
const typeText = (t) => (TYPES.find((x) => x[0] === t) || [t, label(t)])[1];

export async function render(el, route) {
  const q = route.query;
  const emps = await API.get('/employees/options');
  el.innerHTML = `
    <div class="page-head"><div><h1>Cash Advances &amp; Deductions</h1><p>Cash advances, loans, equipment and other deductions. Installments are deducted automatically when a payroll is approved.</p></div>
      <div class="btn-group"><button class="btn" id="xl">${icon('download')} Excel</button><button class="btn" id="pdf">${icon('print')} PDF</button><button class="btn primary" id="add">${icon('plus')} New record</button></div></div>
    <div class="grid g2-1">
      <div class="card"><div class="filters">
        <input type="search" id="s" placeholder="Search worker or description…" value="${esc(q.search || '')}">
        <select id="e">${options(emps, q.employee_id, { blank: 'All workers', text: (e) => `${e.last_name}, ${e.first_name}` })}</select>
        <select id="t">${options(TYPES.map(([id, name]) => ({ id, name })), q.type, { blank: 'All types' })}</select>
        <select id="st">${options([{ id: 'open', name: 'With balance' }, { id: 'unpaid', name: 'Unpaid' }, { id: 'partially_paid', name: 'Partially paid' }, { id: 'paid', name: 'Paid' }, { id: 'cancelled', name: 'Cancelled' }], q.status ?? 'open', { blank: 'All statuses' })}</select></div>
        <div id="list">${loading()}</div></div>
      <div class="card"><h3>Outstanding balances</h3><div id="bal">${loading()}</div></div>
    </div>`;
  const qs = () => `search=${encodeURIComponent($('#s', el).value)}&employee_id=${$('#e', el).value}&type=${$('#t', el).value}&status=${$('#st', el).value}`;
  const load = async () => {
    setQuery(Object.fromEntries(new URLSearchParams(qs())));
    const [rows, bal] = await Promise.all([API.get('/cash-advances?' + qs()), API.get('/cash-advances/balances')]);
    $('#list', el).innerHTML = table([
      { label: 'Date', render: (r) => fmtDate(r.transaction_date), cls: 'nowrap' },
      { label: 'Worker', render: (r) => `<b>${esc(r.employee_name)}</b><div class="small muted">${esc(r.employee_code)}</div>` },
      { label: 'Type / description', render: (r) => `${esc(typeText(r.type))}<div class="small muted">${esc(r.description)}</div>` },
      { label: 'Amount', render: (r) => peso(r.amount), cls: 'num' },
      { label: 'Per payroll', render: (r) => peso(r.deduction_per_payroll), cls: 'num hide-sm' },
      { label: 'Paid', render: (r) => peso(r.amount_paid), cls: 'num hide-sm' },
      { label: 'Balance', render: (r) => `<b>${peso(r.status === 'cancelled' ? 0 : r.balance)}</b>`, cls: 'num' },
      { label: 'Status', render: (r) => badge(r.status) },
      { label: '', render: (r) => `<button class="btn sm" data-v="${r.id}">View</button>` },
    ], rows, { emptyTitle: 'No records', emptyText: 'Record a cash advance, loan or deduction with "New record".' });
    $$('[data-v]', el).forEach((b) => b.addEventListener('click', () => viewModal(b.dataset.v, load)));
    $('#bal', el).innerHTML = bal.length ? `<table class="tbl compact"><tbody>${bal.map((b) => `<tr><td>${esc(b.employee_name)}<div class="small muted">${b.open_items} open item(s)</div></td><td class="num"><b>${peso(b.balance)}</b></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>TOTAL</td><td class="num">${peso(bal.reduce((s, b) => s + Number(b.balance), 0))}</td></tr></tfoot></table>` : '<p class="muted small">No outstanding balances.</p>';
  };
  $('#s', el).addEventListener('input', debounce(load, 300));
  ['#e', '#t', '#st'].forEach((s) => $(s, el).addEventListener('change', load));
  $('#add', el).addEventListener('click', () => addModal(emps, load));
  $('#xl', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.download(`/reports/cash_advances?format=xlsx&employee_id=${$('#e', el).value}`)));
  $('#pdf', el).addEventListener('click', (e) => busy(e.currentTarget, () => API.openPdf(`/reports/cash_advances?format=pdf&employee_id=${$('#e', el).value}`)));
  await load();
}

function addModal(emps, onDone) {
  const m = modal({
    title: 'New cash advance / deduction',
    body: `<form id="cf" class="form-grid">
      ${field('Worker', `<select name="employee_id" required>${options(emps.filter((e) => !['resigned', 'terminated'].includes(e.status)), null, { blank: '— Select worker —', text: (e) => `${e.last_name}, ${e.first_name} (${e.employee_code})` })}</select>`, { req: true, full: true })}
      ${field('Type', `<select name="type">${TYPES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`, { req: true })}
      ${field('Date', `<input type="date" name="transaction_date" required value="${today()}" max="${today()}">`, { req: true })}
      ${field('Amount (₱)', '<input type="number" name="amount" step="0.01" min="1" required>', { req: true })}
      ${field('Deduct per payroll (₱)', '<input type="number" name="deduction_per_payroll" step="0.01" min="1">', { hint: 'Installment. Empty = deduct full amount on next payroll' })}
      ${field('Description', '<input name="description" required maxlength="255" placeholder="e.g. Cash advance for medicine, Lost hammer">', { req: true, full: true })}
    </form><p class="small muted">Deductions never make a worker's net pay negative — any remainder carries over to the next payroll.</p>`,
    foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>',
  });
  $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const f = $('#cf', m.el); if (!f.reportValidity()) return;
    await API.post('/cash-advances', formData(f)); m.close(); toast('Record saved', 'success'); onDone();
  }));
}

async function viewModal(id, onDone) {
  const r = await API.get(`/cash-advances/${id}`);
  const open = ['unpaid', 'partially_paid'].includes(r.status);
  const m = modal({
    title: `${typeText(r.type)} — ${r.employee_name}`, size: 'wide',
    body: `<dl class="kv"><dt>Description</dt><dd>${esc(r.description)}</dd><dt>Date</dt><dd>${fmtDate(r.transaction_date)}</dd>
      <dt>Amount</dt><dd>${peso(r.amount)}</dd><dt>Deduction per payroll</dt><dd>${peso(r.deduction_per_payroll)}</dd>
      <dt>Paid</dt><dd>${peso(r.amount_paid)}</dd><dt>Remaining balance</dt><dd class="text-orange">${peso(r.status === 'cancelled' ? 0 : r.balance)}</dd>
      <dt>Status</dt><dd>${badge(r.status)}</dd><dt>Recorded by</dt><dd>${esc(r.recorded_by_name || '—')} • ${fmtDateTime(r.created_at)}</dd></dl>
      <h4 class="mt">Payments</h4>${table([
        { label: 'Date', render: (p) => fmtDate(p.payment_date) }, { label: 'Amount', render: (p) => peso(p.amount), cls: 'num' },
        { label: 'Source', render: (p) => (p.payroll_code ? `Payroll ${esc(p.payroll_code)}` : esc(p.notes || 'Manual')) }, { label: 'Recorded by', render: (p) => esc(p.recorded_by_name || 'System') },
      ], r.payments, { emptyTitle: 'No payments yet' })}
      ${open ? `<h4 class="mt">Edit / record repayment</h4><form id="ef" class="row"><input name="description" value="${esc(r.description)}" maxlength="255" style="flex:1;min-width:200px"><input type="number" name="deduction_per_payroll" step="0.01" min="1" value="${r.deduction_per_payroll}" style="width:130px" title="Deduct per payroll"><button class="btn">Save changes</button></form>
        <form id="pf" class="row mt-s"><input type="number" name="amount" step="0.01" min="0.01" max="${r.balance}" required placeholder="Repayment ₱" style="width:140px"><input type="date" name="payment_date" value="${today()}" max="${today()}" required><input name="notes" placeholder="Notes (e.g. paid in cash)" maxlength="255" style="flex:1;min-width:160px"><button class="btn success">Record repayment</button></form>` : ''}`,
    foot: `${open && Number(r.amount_paid) === 0 ? '<button class="btn danger" id="cancel">Cancel record</button>' : ''}<button class="btn" data-close>Close</button>`,
  });
  const after = () => { m.close(); onDone(); };
  $('#ef', m.el)?.addEventListener('submit', (e) => { e.preventDefault(); busy(e.submitter, async () => { await API.patch(`/cash-advances/${id}`, formData(e.target)); toast('Updated', 'success'); after(); }); });
  $('#pf', m.el)?.addEventListener('submit', (e) => { e.preventDefault(); if (!e.target.reportValidity()) return; busy(e.submitter, async () => { await API.post(`/cash-advances/${id}/payments`, formData(e.target)); toast('Repayment recorded', 'success'); after(); }); });
  $('#cancel', m.el)?.addEventListener('click', async () => {
    const reason = await askReason('Why cancel this record?', { title: 'Cancel record', ok: 'Cancel record', danger: true });
    if (reason) busy(null, async () => { await API.post(`/cash-advances/${id}/cancel`, { reason }); toast('Record cancelled', 'success'); after(); });
  });
}
