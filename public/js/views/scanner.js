// QR / Barcode attendance scanner: phone camera, laptop webcam, USB and Bluetooth (keyboard-wedge) scanners.
import * as API from '../api.js';
import { getCtx } from '../app.js';
import { esc, $, $$, fmtTime, avatar, badge, icon, toast, options, empty, methodLabel, today } from '../ui.js';
import { manualEntryModal } from './attendance.js';

let audioCtx = null;
function beep(kind) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const seq = kind === 'time_in' ? [[880, 0, 0.12], [1320, 0.13, 0.18]]      // rising: TIME IN
      : kind === 'time_out' ? [[1320, 0, 0.12], [880, 0.13, 0.12], [660, 0.27, 0.2]] // falling: TIME OUT
        : [[220, 0, 0.18], [180, 0.2, 0.3]];                                       // low buzz: error
    for (const [f, t, d] of seq) {
      const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
      o.type = kind === 'error' ? 'square' : 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.35, audioCtx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + t + d);
      o.connect(g).connect(audioCtx.destination); o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + d + 0.05);
    }
    if (navigator.vibrate) navigator.vibrate(kind === 'error' ? [80, 60, 80] : 60);
  } catch { /* audio not available */ }
}

function unlockAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch { /* ignore */ }
}

function defaultDeviceName() {
  const ua = navigator.userAgent;
  if (/BuildForceAndroid/.test(ua)) return 'Android app';
  if (/Android/.test(ua)) return 'Android phone (browser)';
  if (/iPhone|iPad/.test(ua)) return 'iPhone/iPad';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Mac/.test(ua)) return 'Mac';
  return 'Browser';
}

export async function render(el) {
  const ctx = getCtx();
  const projects = await API.get('/projects/options');
  let mode = sessionStorage.getItem('bf-scan-mode') || ctx.me.scanner_mode || 'auto';
  let device = localStorage.getItem('bf-device-name') || defaultDeviceName();
  localStorage.setItem('bf-device-name', device);
  let scanner = null; let lastCode = ''; let lastAt = 0; let busyScan = false; let liveTimer = null;

  el.innerHTML = `
    <div class="page-head"><div><h1>QR / Barcode Scanner</h1><p>${esc(new Date().toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))} — scan worker ID to record TIME IN / TIME OUT</p></div>
      <div class="btn-group"><button class="btn" id="manual">${icon('edit')} Manual entry (emergency)</button><button class="btn" id="fullscreen">${icon('eye')} Full screen</button></div></div>
    <div class="scanner-layout">
      <div>
        <div class="card">
          <div class="scan-modes mb" id="modes">
            <button data-m="auto">AUTO<br><span class="small">In / Out</span></button>
            <button data-m="time_in">TIME IN<br><span class="small">only</span></button>
            <button data-m="time_out">TIME OUT<br><span class="small">only</span></button>
          </div>
          <div class="camera-box" id="cam-box">
            <div id="reader"></div>
            <div class="placeholder" id="cam-placeholder">${icon('camera')}<div class="mt-s">Camera is off</div><div class="small">Tap <b>Start camera</b> or use a USB / Bluetooth scanner below</div></div>
          </div>
          <div class="row mt">
            <button class="btn primary grow" id="cam-toggle">${icon('camera')} Start camera</button>
            <select id="cam-select" class="grow hidden" aria-label="Camera"></select>
          </div>
          <div class="field mt">
            <label for="usb">${icon('keyboard')} USB / Bluetooth scanner or type the code</label>
            <input id="usb" class="usb-input mono" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Click here, then scan the barcode…">
            <span class="hint">Most USB and Bluetooth barcode scanners type the code and press Enter automatically. Keep this box selected.</span>
          </div>
          <div class="form-grid mt">
            <div class="field"><label>Project / site (optional)</label><select id="project">${options(projects, sessionStorage.getItem('bf-scan-project'), { blank: "Worker's assigned project", text: (p) => `${p.project_code} – ${p.name}` })}</select></div>
            <div class="field"><label>This device</label><input id="device" maxlength="60" value="${esc(device)}"></div>
          </div>
        </div>
      </div>
      <div>
        <div class="scan-result" id="result"><div class="muted">${icon('scan')}</div><div><div class="big" style="color:var(--navy)">Ready to scan</div><div class="muted">Point the camera at a worker's QR code or barcode.</div></div></div>
        <div class="card mt flush"><h3 style="padding-bottom:6px">Currently timed in <span class="badge blue" id="working-count">0</span></h3><div class="live-list" id="working" style="padding:0 16px 10px"></div></div>
        <div class="card mt flush"><h3 style="padding-bottom:6px">Recent scans <span class="small muted" id="done-count"></span></h3><div class="live-list" id="scans" style="padding:0 16px 10px"></div></div>
      </div>
    </div>`;

  const setMode = (m) => { mode = m; sessionStorage.setItem('bf-scan-mode', m); $$('#modes button', el).forEach((b) => b.classList.toggle('active', b.dataset.m === m)); };
  setMode(mode);
  $$('#modes button', el).forEach((b) => b.addEventListener('click', () => setMode(b.dataset.m)));
  $('#device', el).addEventListener('change', (e) => { device = e.target.value.trim() || defaultDeviceName(); localStorage.setItem('bf-device-name', device); toast('Device name saved', 'success'); });
  $('#project', el).addEventListener('change', (e) => sessionStorage.setItem('bf-scan-project', e.target.value));
  $('#manual', el).addEventListener('click', () => manualEntryModal(null, loadLive));
  $('#fullscreen', el).addEventListener('click', () => { const d = document.documentElement; if (!document.fullscreenElement) d.requestFullscreen?.(); else document.exitFullscreen?.(); });

  // ---------- processing ----------
  async function process(raw, method) {
    const code = String(raw || '').trim();
    if (!code) return;
    const now = Date.now();
    if (method !== 'usb_scanner' && code === lastCode && now - lastAt < 4000) return; // same code held in front of the camera
    if (busyScan) return;
    lastCode = code; lastAt = now; busyScan = true;
    try {
      const r = await API.post('/attendance/scan', { code, mode, method, device, project_id: $('#project', el).value || null }, { quiet: true });
      showResult(r);
      beep(r.ok ? r.action : 'error');
      if (r.ok) loadLive();
    } catch (e) {
      showResult({ ok: false, message: e.message });
      beep('error');
    } finally { busyScan = false; }
  }
  function showResult(r) {
    const box = $('#result', el);
    const cls = !r.ok ? 'err' : r.action === 'time_in' ? 'in' : 'out';
    const title = !r.ok ? (r.reason === 'invalid_code' ? 'INVALID CODE' : 'NOT RECORDED') : r.action === 'time_in' ? 'TIME IN ✓' : 'TIME OUT ✓';
    const e = r.employee;
    box.className = `scan-result ${cls} flash-in`;
    box.innerHTML = `${e ? avatar(e.name, e.photo_url, 'xl') : `<div class="avatar xl">${icon(r.ok ? 'check' : 'alert')}</div>`}
      <div class="grow"><div class="big">${esc(title)}</div>
      ${e ? `<div class="emp">${esc(e.name)}</div><div class="muted">${esc(e.employee_code)} • ${esc(e.position || 'No position')}${e.project ? ' • ' + esc(e.project) : ''}</div>` : ''}
      <div class="mt-s">${esc(r.message || '')}</div>
      ${r.record ? `<div class="small muted mt-s">Date ${esc(r.record.work_date)} • In ${fmtTime(r.record.time_in)}${r.record.time_out ? ' • Out ' + fmtTime(r.record.time_out) : ''}</div>` : ''}</div>`;
    void box.offsetWidth; // restart animation
  }

  // ---------- USB / Bluetooth keyboard-wedge scanners ----------
  const usb = $('#usb', el);
  usb.addEventListener('focus', unlockAudio, { once: true });
  usb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); const v = usb.value; usb.value = ''; process(v, 'usb_scanner'); }
  });
  // If focus is on nothing in particular, keystrokes from a scanner go into the box
  const keyCapture = (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('.modal-bg')) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { usb.focus(); }
  };
  document.addEventListener('keydown', keyCapture);
  usb.focus();

  // ---------- camera (html5-qrcode) ----------
  const camBtn = $('#cam-toggle', el);
  const camSelect = $('#cam-select', el);
  async function startCamera(cameraId) {
    if (!window.Html5Qrcode) { toast('Scanner library did not load. Check the internet connection.', 'error'); return; }
    unlockAudio(); // browsers only allow sound after a user gesture
    const F = window.Html5QrcodeSupportedFormats;
    scanner = scanner || new window.Html5Qrcode('reader', {
      formatsToSupport: [F.QR_CODE, F.CODE_128, F.CODE_39, F.CODE_93, F.EAN_13, F.EAN_8, F.UPC_A, F.ITF, F.CODABAR],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true }, verbose: false,
    });
    const cfg = { fps: 12, qrbox: (w, h) => ({ width: Math.floor(Math.min(w, h * 1.6) * 0.8), height: Math.floor(h * 0.6) }), aspectRatio: 1.333, disableFlip: false };
    const onScan = (text, result) => {
      const fmt = result && result.result && result.result.format ? result.result.format.formatName || '' : '';
      process(text, /QR/i.test(fmt) || !fmt ? 'qr_camera' : 'barcode_camera');
    };
    try {
      await scanner.start(cameraId ? { deviceId: { exact: cameraId } } : { facingMode: 'environment' }, cfg, onScan, () => {});
      $('#cam-placeholder', el).classList.add('hidden');
      if (!$('#cam-box .frame', el)) $('#cam-box', el).insertAdjacentHTML('beforeend', '<div class="frame"></div>');
      camBtn.innerHTML = `${icon('x')} Stop camera`; camBtn.classList.remove('primary');
      try {
        const cams = await window.Html5Qrcode.getCameras();
        if (cams.length > 1) {
          const cur = scanner.getRunningTrackSettings ? scanner.getRunningTrackSettings().deviceId : null;
          camSelect.innerHTML = cams.map((c) => `<option value="${esc(c.id)}" ${c.id === (cameraId || cur) ? 'selected' : ''}>${esc(c.label || 'Camera')}</option>`).join('');
          camSelect.classList.remove('hidden');
        }
      } catch { /* ignore */ }
    } catch (e) {
      const msg = /NotAllowed|Permission/i.test(String(e)) ? 'Camera permission was denied. Allow camera access in the browser/app settings and try again.'
        : /secure|https/i.test(String(e)) || !window.isSecureContext ? 'The camera only works on HTTPS (or localhost). Open the system using its https:// address.'
          : `Could not start the camera: ${e && e.message ? e.message : e}`;
      toast(msg, 'error', 7000);
      showResult({ ok: false, message: msg });
    }
  }
  async function stopCamera() {
    if (scanner && scanner.isScanning) { try { await scanner.stop(); } catch { /* ignore */ } }
    const fr = $('#cam-box .frame', el); if (fr) fr.remove();
    const ph = $('#cam-placeholder', el); if (ph) ph.classList.remove('hidden');
    camBtn.innerHTML = `${icon('camera')} Start camera`; camBtn.classList.add('primary');
  }
  camBtn.addEventListener('click', () => (scanner && scanner.isScanning ? stopCamera() : startCamera(camSelect.value || null)));
  camSelect.addEventListener('change', async () => { await stopCamera(); startCamera(camSelect.value); });
  if (sessionStorage.getItem('bf-cam-on') === '1') startCamera(null);

  // ---------- live lists ----------
  async function loadLive() {
    try {
      const d = await API.get('/attendance/live', { quiet: true });
      $('#working-count', el).textContent = d.working.length;
      $('#done-count', el).textContent = `${d.completed_today} completed today`;
      $('#working', el).innerHTML = d.working.length ? d.working.map((w) => `<div class="live-item">${avatar(`${w.first_name} ${w.last_name}`, w.photo_url)}<div class="grow"><b>${esc(w.first_name)} ${esc(w.last_name)}</b><div class="small muted">${esc(w.employee_code)} • ${esc(w.position_name || '')} ${w.project_name ? '• ' + esc(w.project_name) : ''}</div></div><div class="right small"><b>${fmtTime(w.time_in)}</b>${w.work_date < today() ? '<div>' + badge('incomplete', 'Yesterday') + '</div>' : ''}${w.late_minutes ? '<div>' + badge('late', `Late ${w.late_minutes}m`) + '</div>' : ''}</div></div>`).join('') : empty('Nobody is timed in', '', 'users');
      $('#scans', el).innerHTML = d.scans.length ? d.scans.map((s) => `<div class="live-item"><div class="grow"><b>${s.first_name ? esc(s.first_name + ' ' + s.last_name) : 'Unknown code'}</b><div class="small muted">${fmtTime(s.created_at)} • ${esc(methodLabel(s.method))} • ${esc(s.device || '')}</div>${s.result === 'rejected' ? `<div class="small text-red">${esc(s.message)}</div>` : ''}</div>${badge(s.result === 'rejected' ? 'rejected' : s.result, s.result === 'rejected' ? 'Rejected' : s.result === 'time_in' ? 'IN' : 'OUT')}</div>`).join('') : empty('No scans yet');
    } catch { /* offline: keep old list */ }
  }
  loadLive();
  liveTimer = setInterval(loadLive, 20000);

  return () => {
    clearInterval(liveTimer);
    document.removeEventListener('keydown', keyCapture);
    sessionStorage.setItem('bf-cam-on', scanner && scanner.isScanning ? '1' : '0');
    stopCamera();
  };
}
