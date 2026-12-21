// "Get the Android app" page (all roles) + the APK panel reused in Settings → Mobile Application.
import * as API from '../api.js';
import { esc, $, fmtDate, bytes, icon, loading, empty } from '../ui.js';

const installedVersion = () => (/BuildForceAndroid\/(\d+\.\d+\.\d+)/.exec(navigator.userAgent) || [])[1] || null;
const cmpV = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1; return 0; };

export const INSTALL_STEPS = `
  <ol class="steps">
    <li>Tap <b>Download APK</b> (or scan the QR code with the phone's camera). The file is downloaded from GitHub Releases.</li>
    <li>Open the downloaded file <b>buildforce.apk</b> from the notification or the <b>Files / Downloads</b> app.</li>
    <li>If Android says <i>"For your security, your phone is not allowed to install unknown apps from this source"</i>, tap <b>Settings</b> and turn on <b>Allow from this source</b> for your browser or Files app, then go back.</li>
    <li>Tap <b>Install</b>. If Google Play Protect shows a warning, tap <b>More details → Install anyway</b> (the app is distributed directly by your company, not through the Play Store).</li>
    <li>Open <b>BuildForce</b>. On first launch, enter the system web address given by your admin (e.g. <code>https://yourcompany.vercel.app</code>), then sign in with your username and password.</li>
    <li>Allow <b>Camera</b> permission when asked — it is needed to scan QR codes and barcodes.</li>
  </ol>
  <div class="alert warn mt-s"><b>Important:</b> a website cannot install or update an Android app by itself. You always download the APK and approve the installation in Android. To update, download the newer APK and install it over the old one — your login and data stay (data is stored online in the company database).</div>`;

/** Renders the APK download card into `box`. Uses the public /api/app-version endpoint. */
export async function apkPanel(box, { compact = false } = {}) {
  box.innerHTML = loading();
  let v;
  try { v = await API.get('/app-version'); } catch (e) { box.innerHTML = `<div class="alert error">${esc(e.message)}</div>`; return; }
  const url = v.download_url || (v.latest && v.latest.apk_url);
  const inst = installedVersion();
  if (!url) {
    box.innerHTML = empty('The Android app is not published yet', 'Ask the Super Admin to set the GitHub repository or APK download link in Settings → Mobile Application.', 'android');
    return;
  }
  const update = inst && v.latest && cmpV(v.latest.version, inst) > 0;
  box.innerHTML = `
    ${update ? `<div class="alert warn mb"><b>Update available:</b> you have version ${esc(inst)}; version ${esc(v.latest.version)} is ready. Download it and install over the current app.</div>` : ''}
    ${inst && !update ? `<div class="alert success mb">You are using the Android app version ${esc(inst)}${v.latest && v.latest.version === inst ? ' — this is the latest version.' : '.'}</div>` : ''}
    <div class="apk-box">
      <div class="apk-info">
        <div class="apk-icon">${icon('android')}</div>
        <div><h3 style="margin:0">BuildForce for Android</h3>
          <dl class="kv mt-s">
            <dt>Latest version</dt><dd>${v.latest ? esc(v.latest.version) : '—'}</dd>
            <dt>File size</dt><dd>${v.latest ? bytes(v.latest.file_size) : '—'}</dd>
            <dt>Updated</dt><dd>${v.latest ? fmtDate(String(v.latest.released_at).slice(0, 10)) : '—'}</dd>
            <dt>Requires</dt><dd>Android 8.0 or newer, camera</dd>
          </dl>
          <a class="btn primary mt" href="${esc(url)}" target="_blank" rel="noopener" download>${icon('download')} Download APK</a>
        </div>
      </div>
      <div class="apk-qr"><img src="/api/app-download-qr.png" alt="QR code to download the APK" width="180" height="180" onerror="this.parentElement.style.display='none'"><div class="small muted">Scan with your phone camera to download</div></div>
    </div>
    ${v.latest && v.latest.release_notes ? `<details class="mt"><summary><b>What's new in ${esc(v.latest.version)}</b></summary><div class="msg" style="white-space:pre-wrap;margin-top:6px">${esc(v.latest.release_notes)}</div></details>` : ''}
    ${compact ? '' : `<h3 class="mt">How to install</h3>${INSTALL_STEPS}`}`;
}

export async function render(el) {
  el.innerHTML = `<div class="page-head"><div><h1>Get the Android App</h1><p>Install BuildForce on an Android phone for camera scanning, attendance and payslips.</p></div></div>
    <div class="card" id="apk"></div>
    <div class="card mt"><h3>Prefer not to install?</h3><p class="muted">You can also use BuildForce directly in Chrome. Open the menu (⋮) and choose <b>Add to Home screen</b> / <b>Install app</b> to get an icon like a normal app.</p></div>`;
  await apkPanel($('#apk', el));
}
