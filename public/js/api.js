// API client: Supabase Auth session + calls to the BuildForce API (/api/*).
let config = null;
let sb = null;

export async function loadConfig() {
  if (config) return config;
  const r = await fetch('/api/config');
  if (!r.ok) throw new Error('Cannot reach the server');
  config = await r.json();
  if (!config.supabaseUrl || !config.supabaseAnonKey) throw new Error('Server is missing SUPABASE_URL / SUPABASE_ANON_KEY settings');
  sb = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'buildforce-auth' },
  });
  return config;
}
export const getConfig = () => config;
export const supabase = () => sb;

export async function signIn(username, password) {
  // Forgiving username: "@cw-0006", " Juan " and "CW-0006" all mean the same account.
  const u = String(username || '').trim().replace(/^@+/, '').replace(/\s+/g, '').toLowerCase();
  if (!u) throw new Error('Enter your username');
  const email = u.includes('@') ? u : `${u}@${config.emailDomain}`;
  let { error } = await sb.auth.signInWithPassword({ email, password });
  // Phone keyboards sometimes add a space before/after the password
  if (error && error.message === 'Invalid login credentials' && password.trim() !== password) {
    ({ error } = await sb.auth.signInWithPassword({ email, password: password.trim() }));
  }
  if (error) {
    if (error.message === 'Invalid login credentials') throw new Error('Incorrect username or password. Check capital letters in the password, or ask the office to reset it.');
    if (/rate limit|too many/i.test(error.message)) throw new Error('Too many sign-in attempts. Please wait a few minutes and try again.');
    throw new Error(error.message);
  }
}
export async function signOut() { try { await sb.auth.signOut(); } catch { /* ignore */ } }
export async function token() {
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.access_token : null;
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export class ApiError extends Error { constructor(status, message, data) { super(message); this.status = status; this.data = data; } }

let pending = 0;
function loader(delta) {
  pending += delta;
  let bar = document.querySelector('.page-loader');
  if (!bar) { bar = document.createElement('div'); bar.className = 'page-loader'; document.body.appendChild(bar); }
  bar.style.width = pending > 0 ? '70%' : '100%';
  if (pending <= 0) setTimeout(() => { if (pending <= 0) bar.style.width = '0'; }, 250);
}

export async function api(path, { method = 'GET', body, raw = false, quiet = false } = {}) {
  const headers = {};
  const t = await token();
  if (t) headers.Authorization = `Bearer ${t}`;
  const dev = localStorage.getItem('bf-device-name');
  if (dev) headers['X-Device-Name'] = dev;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (!quiet) loader(1);
  let r;
  try {
    r = await fetch('/api' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'No internet connection or the server is unreachable.');
  } finally { if (!quiet) loader(-1); }
  if (r.status === 401) { onUnauthorized(); throw new ApiError(401, 'Your session has expired. Please sign in again.'); }
  if (raw) {
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new ApiError(r.status, j.error || 'Request failed', j); }
    return r;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok && !(r.status === 422 && data && data.ok === false)) throw new ApiError(r.status, data.error || 'Request failed', data);
  return data;
}
export const get = (p, o) => api(p, o);
export const post = (p, body, o) => api(p, { method: 'POST', body: body || {}, ...o });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const patch = (p, body) => api(p, { method: 'PATCH', body });
export const del = (p, body) => api(p, { method: 'DELETE', body });

/** Inside the BuildForce Android app, files are saved to Downloads by the native side (WebView cannot save blobs). */
export const nativeApp = () => (typeof window !== 'undefined' && window.BuildForceNative && typeof window.BuildForceNative.saveFile === 'function' ? window.BuildForceNative : null);
async function saveNative(blob, name) {
  const b64 = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(new Error('Could not read the file'));
    fr.readAsDataURL(blob);
  });
  const err = nativeApp().saveFile(b64, name, blob.type || 'application/octet-stream');
  if (err) throw new Error(err);
}
const fileName = (r, fallback) => (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || fallback;

/** Download a file from the API (PDF/XLSX/CSV/PNG). */
export async function download(path, { method = 'GET', body, filename } = {}) {
  const r = await api(path, { method, body, raw: true });
  const blob = await r.blob();
  const name = filename || fileName(r, 'download');
  if (nativeApp()) return saveNative(blob, name);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
/** Phone/tablet browsers, or any browser without a PDF viewer (Chrome on Android cannot show a PDF opened in a new tab: it stays blank). */
const mobileBrowser = () => navigator.pdfViewerEnabled === false || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/**
 * Open a PDF for viewing / printing.
 *  - Android app: saved to Downloads/BuildForce and opened in the phone's PDF viewer.
 *  - Phone browser: downloaded (open it from the notification or Downloads, then Print / Share).
 *  - Computer: opened in a new tab (use the browser's Print button); downloaded if popups are blocked.
 */
export async function openPdf(path, { method = 'GET', body } = {}) {
  if (nativeApp()) {
    const r = await api(path, { method, body, raw: true });
    return saveNative(await r.blob(), fileName(r, 'document.pdf'));
  }
  if (mobileBrowser()) {
    const r = await api(path, { method, body, raw: true });
    const name = fileName(r, 'document.pdf');
    saveBlob(new Blob([await r.blob()], { type: 'application/pdf' }), name);
    showNotice(`PDF downloaded: ${name}. Open it from the notification bar or the Downloads folder, then tap Print or Share.`);
    return;
  }
  const w = window.open('', '_blank');
  if (w) { try { w.document.title = 'Loading PDF…'; w.document.body.innerHTML = '<p style="font:16px sans-serif;padding:24px">Preparing the PDF…</p>'; } catch { /* ignore */ } }
  try {
    const r = await api(path, { method, body, raw: true });
    const name = fileName(r, 'document.pdf');
    const blob = new Blob([await r.blob()], { type: 'application/pdf' });
    if (w && !w.closed) w.location.href = URL.createObjectURL(blob);
    else { saveBlob(blob, name); showNotice(`PDF downloaded: ${name}`); }
  } catch (e) { if (w) w.close(); throw e; }
}
function showNotice(msg) {
  import('./ui.js').then((ui) => ui.toast(msg, 'success', 7000)).catch(() => {});
}
/** Fetch an authenticated image as an object URL */
export async function imageUrl(path) {
  const r = await api(path, { raw: true, quiet: true });
  return URL.createObjectURL(await r.blob());
}
