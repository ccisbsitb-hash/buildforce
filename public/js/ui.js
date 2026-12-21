// Shared UI helpers: escaping, formatting (Asia/Manila, ₱), toasts, modals, confirm dialogs, tables, forms.
import icons from './icons.js';

export const TZ = 'Asia/Manila';
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- formatting ----------
export const peso = (n) => '₱' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = (n, d = 2) => Number(n || 0).toLocaleString('en-PH', { maximumFractionDigits: d });
export function today() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
export function startOfWeek(d) { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); return addDays(d, -((wd + 6) % 7)); }
export const fmtDate = (d) => (d ? new Date(String(d).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }) : '—');
export const fmtDateLong = (d) => (d ? new Date(String(d).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : '—');
export const fmtTime = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : '—');
export const fmtDateTime = (ts) => (ts ? new Date(ts).toLocaleString('en-PH', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
export const localTime = (ts) => (ts ? new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts)) : '');
export const localDate = (ts) => (ts ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ts)) : '');
export const label = (s) => (s ? String(s).replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()) : '');
export const bytes = (n) => (!n ? '—' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1024).toFixed(0) + ' KB');
export const fullName = (e) => [e.first_name, e.last_name].filter(Boolean).join(' ');
export const initials = (n) => String(n || '?').split(/[\s,]+/).filter(Boolean).map((s) => s[0]).slice(0, 2).join('').toUpperCase();
export const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- badges ----------
const STATUS = {
  present: 'green', completed: 'green', paid: 'green', approved: 'green', active: 'green', ongoing: 'blue', time_in: 'green',
  working: 'blue', late: 'amber', half_day: 'purple', incomplete: 'red', absent: 'red', rejected: 'red', cancelled: '', terminated: 'red',
  pending: 'amber', draft: 'amber', unpaid: 'red', partially_paid: 'amber', on_leave: 'purple', on_hold: 'amber', planning: 'orange',
  inactive: '', resigned: '', time_out: 'blue', super_admin: 'navy', admin: 'orange', worker: 'blue', high: 'red', emergency: 'red',
};
export const badge = (s, text) => `<span class="badge ${STATUS[s] || ''}">${esc(text || label(s))}</span>`;
export function avatar(name, url, cls = '') {
  return url ? `<img class="avatar ${cls}" src="${esc(url)}" alt="" loading="lazy">` : `<span class="avatar ${cls}">${esc(initials(name))}</span>`;
}
export const person = (name, url, sub) => `<div class="person">${avatar(name, url)}<div><div class="nm">${esc(name)}</div>${sub ? `<div class="small muted">${esc(sub)}</div>` : ''}</div></div>`;
export const loading = (t = 'Loading…') => `<div class="loading"><div class="spinner"></div>${esc(t)}</div>`;
export const empty = (title = 'Nothing here yet', text = '', icon = 'inbox') => `<div class="empty">${icons[icon] || icons.inbox}<div class="t">${esc(title)}</div><div>${esc(text)}</div></div>`;
export const icon = (n) => icons[n] || '';

// ---------- toasts ----------
export function toast(message, type = 'info', ms = 3500) {
  let box = $('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = message;
  box.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, ms);
}
export const toastError = (e) => toast(e && e.message ? e.message : String(e), 'error', 5000);

// ---------- modal ----------
export function modal({ title, body = '', foot = '', size = '', onClose } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true"><div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icons.x}</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  bg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  const first = bg.querySelector('input:not([type=hidden]), select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return { el: bg, body: bg.querySelector('.modal-body'), close };
}

/** Confirmation dialog → Promise<boolean> */
export function confirmDialog(message, { title = 'Please confirm', ok = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title, body: `<p style="margin:0;white-space:pre-wrap">${esc(message)}</p>`,
      foot: `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    m.el.querySelector('[data-ok]').addEventListener('click', () => { done = true; m.close(); resolve(true); });
  });
}
/** Ask for a required reason → Promise<string|null> */
export function askReason(message, { title = 'Reason required', ok = 'Submit', danger = false, placeholder = 'Enter the reason…', extra = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal({
      title, body: `<p style="margin-top:0">${esc(message)}</p>${extra}<div class="field"><label>Reason <span class="req">*</span></label><textarea name="reason" maxlength="255" placeholder="${esc(placeholder)}"></textarea></div>`,
      foot: `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button>`,
      onClose: () => { if (!done) resolve(null); },
    });
    m.el.querySelector('[data-ok]').addEventListener('click', () => {
      const v = m.el.querySelector('textarea').value.trim();
      if (v.length < 3) { toast('Please enter a reason (at least 3 characters)', 'warn'); return; }
      done = true; m.close(); resolve(v);
    });
  });
}

// ---------- forms ----------
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.array !== undefined) { (out[el.name] ||= []); if (el.checked) out[el.name].push(Number(el.value)); } else out[el.name] = el.checked; }
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else if (el.type === 'file') continue;
    else out[el.name] = el.value === '' ? null : el.value;
  }
  return out;
}
export const options = (list, selected, { value = 'id', text = 'name', blank } = {}) =>
  (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
  list.map((o) => { const v = typeof o === 'object' ? o[value] : o; const t = typeof o === 'object' ? (typeof text === 'function' ? text(o) : o[text]) : label(o); return `<option value="${esc(v)}" ${String(v) === String(selected ?? '') ? 'selected' : ''}>${esc(t)}</option>`; }).join('');
export function field(lbl, input, { req = false, full = false, hint = '' } = {}) {
  return `<div class="field ${full ? 'full' : ''}"><label>${esc(lbl)}${req ? ' <span class="req">*</span>' : ''}</label>${input}${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`;
}
/** Disable a button while an async action runs, show errors as toast */
export async function busy(btn, fn) {
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner sm"></span> Please wait…'; }
  try { return await fn(); } catch (e) { toastError(e); return undefined; } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
}

/** Resize an image File to a JPEG data URL (keeps uploads small) */
export function resizeImage(file, max = 480, quality = 0.85) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('Please choose an image file'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Could not read the image'));
    img.src = url;
  });
}

/** Simple client-side table with optional search box & paging. columns: [{label, render(row), cls}] */
export function table(columns, rows, { emptyTitle = 'No records found', emptyText = '', foot = '', rowAttr = () => '' } = {}) {
  if (!rows.length) return empty(emptyTitle, emptyText);
  return `<div class="table-wrap"><table class="tbl"><thead><tr>${columns.map((c) => `<th class="${c.cls || ''}">${c.labelHtml || esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, i) => `<tr ${rowAttr(r, i)}>${columns.map((c) => `<td class="${c.cls || ''}">${c.render(r, i)}</td>`).join('')}</tr>`).join('')}</tbody>
    ${foot ? `<tfoot>${foot}</tfoot>` : ''}</table></div>`;
}

export function statusOfAttendance(r) {
  const st = r.display_status || r.status;
  let html = badge(st);
  if (r.late_minutes > 0 && st !== 'late') html += ' ' + badge('late', `Late ${r.late_minutes}m`);
  else if (st === 'late') html = badge('late', `Late ${r.late_minutes}m`);
  if (r.undertime_minutes > 0 && r.time_out) html += ' ' + badge('', `Early out ${r.undertime_minutes}m`);
  if (r.overtime_hours > 0) html += ' ' + badge(r.overtime_approved ? 'approved' : 'pending', `OT ${num(r.overtime_hours)}h${r.overtime_approved ? '' : ' (pending)'}`);
  return html;
}
export const methodLabel = (m) => ({ qr_camera: 'QR (camera)', barcode_camera: 'Barcode (camera)', usb_scanner: 'USB/Bluetooth scanner', manual: 'Manual entry' }[m] || label(m) || '—');
