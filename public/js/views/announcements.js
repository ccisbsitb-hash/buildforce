import * as API from '../api.js';
import { esc, $, $$, fmtDate, fmtDateTime, badge, icon, modal, confirmDialog, toast, busy, formData, options, field, label, loading, empty, today } from '../ui.js';

const CATS = [['company', 'Company news'], ['schedule', 'Work schedule'], ['assignment', 'Site assignment'], ['holiday', 'Holiday'], ['payroll', 'Payroll notice'], ['emergency', 'Emergency']];
const catText = (c) => (CATS.find((x) => x[0] === c) || [c, label(c)])[1];

/** Shared renderer for one announcement (used by worker portal too) */
export function announcementCard(a, actions = '') {
  const expired = a.expires_on && a.expires_on < today();
  return `<div class="announce ${a.priority === 'high' || a.category === 'emergency' ? 'high' : ''}" style="${expired ? 'opacity:.6' : ''}">
    <div class="row between"><b>${a.is_pinned ? '📌 ' : ''}${esc(a.title)}</b><div class="row">${badge(a.category === 'emergency' ? 'emergency' : 'planning', catText(a.category))}${a.priority === 'high' ? badge('high', 'Important') : ''}${expired ? badge('', 'Expired') : ''}${actions}</div></div>
    <div class="msg">${esc(a.message)}</div>
    <div class="meta">${a.project_name ? `For ${esc(a.project_name)} workers` : 'For all workers'} • ${esc(a.created_by_name || 'Admin')} • ${fmtDateTime(a.created_at)}${a.expires_on ? ` • until ${fmtDate(a.expires_on)}` : ''}</div></div>`;
}

export async function render(el) {
  const projects = await API.get('/projects/options');
  el.innerHTML = `<div class="page-head"><div><h1>Announcements</h1><p>Messages shown on workers' dashboards and mobile app.</p></div>
    <button class="btn primary" id="add">${icon('plus')} New announcement</button></div><div id="list">${loading()}</div>`;
  const load = async () => {
    const rows = await API.get('/announcements');
    $('#list', el).innerHTML = rows.length ? rows.map((a) => announcementCard(a, `<button class="icon-btn" data-e="${a.id}" title="Edit">${icon('edit')}</button><button class="icon-btn" data-d="${a.id}" title="Delete">${icon('trash')}</button>`)).join('')
      : empty('No announcements yet', 'Post schedules, site assignments, holidays, payroll notices or emergency alerts.', 'megaphone');
    $$('[data-e]', el).forEach((b) => b.addEventListener('click', () => form(rows.find((r) => String(r.id) === b.dataset.e))));
    $$('[data-d]', el).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog('Delete this announcement?', { danger: true, ok: 'Delete' }))) return;
      busy(b, async () => { await API.del(`/announcements/${b.dataset.d}`); toast('Announcement deleted', 'success'); load(); });
    }));
  };
  const form = (a) => {
    a = a || { category: 'company', priority: 'normal' };
    const m = modal({
      title: a.id ? 'Edit announcement' : 'New announcement',
      body: `<form id="af" class="form-grid">
        ${field('Title', `<input name="title" required minlength="2" maxlength="150" value="${esc(a.title || '')}">`, { req: true, full: true })}
        ${field('Category', `<select name="category">${CATS.map(([v, t]) => `<option value="${v}" ${v === a.category ? 'selected' : ''}>${t}</option>`).join('')}</select>`, { req: true })}
        ${field('Priority', `<select name="priority"><option value="normal">Normal</option><option value="high" ${a.priority === 'high' ? 'selected' : ''}>Important</option></select>`)}
        ${field('Audience', `<select name="project_id">${options(projects, a.project_id, { blank: 'All workers', text: (p) => `Workers of ${p.name}` })}</select>`)}
        ${field('Show until (optional)', `<input type="date" name="expires_on" value="${esc(a.expires_on || '')}">`)}
        ${field('Message', `<textarea name="message" required maxlength="5000" rows="6">${esc(a.message || '')}</textarea>`, { req: true, full: true })}
        <label class="check field full"><input type="checkbox" name="is_pinned" ${a.is_pinned ? 'checked' : ''}> Pin to top</label></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Publish</button>',
    });
    $('#save', m.el).addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const f = $('#af', m.el); if (!f.reportValidity()) return;
      const d = formData(f);
      if (a.id) await API.patch(`/announcements/${a.id}`, d); else await API.post('/announcements', d);
      m.close(); toast('Announcement published', 'success'); load();
    }));
  };
  $('#add', el).addEventListener('click', () => form());
  await load();
}
