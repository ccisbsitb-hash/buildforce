// BuildForce Android launcher: asks for the company's system address once, checks it, then opens it.
// All data lives online in the company's Supabase database; this app is a secure container + camera access.
(function () {
  var KEY = 'bf-server-url';
  var native = window.BuildForceNative || null;
  var $ = function (id) { return document.getElementById(id); };
  var show = function (id) { ['loading', 'setup', 'offline'].forEach(function (x) { $(x).classList.toggle('hidden', x !== id); }); };
  var params = new URLSearchParams(location.search);

  function saved() { try { return (native && native.getServer()) || localStorage.getItem(KEY) || ''; } catch (e) { return localStorage.getItem(KEY) || ''; } }
  function save(url) { localStorage.setItem(KEY, url); if (native) native.setServer(url); }
  function normalize(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { var x = new URL(u); return x.protocol + '//' + x.host; } catch (e) { return ''; }
  }
  function check(url) {
    var ctl = new AbortController();
    var t = setTimeout(function () { ctl.abort(); }, 10000);
    return fetch(url + '/api/health', { signal: ctl.signal, cache: 'no-store' })
      .then(function (r) { clearTimeout(t); return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok || !j.ok) throw new Error(j.error || ('Server error ' + r.status)); return j; }); });
  }
  function open(url) { $('loading-text').textContent = 'Opening ' + url.replace(/^https?:\/\//, '') + '…'; show('loading'); location.replace(url + '/#/'); }

  function start() {
    var url = saved();
    if (!url || params.get('reset') === '1') {
      $('url').value = url || window.BUILDFORCE_DEFAULT_URL || '';
      show('setup');
      return;
    }
    show('loading'); $('loading-text').textContent = 'Connecting…';
    check(url).then(function () { open(url); }).catch(function (e) {
      $('offline-text').textContent = 'Could not connect to ' + url + '. Check your internet connection (mobile data or Wi-Fi) and try again. (' + (e.name === 'AbortError' ? 'timed out' : e.message) + ')';
      show('offline');
    });
  }

  $('f').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var url = normalize($('url').value);
    var msg = $('msg');
    msg.className = 'msg';
    if (!url) { msg.className = 'msg err'; msg.textContent = 'Please enter a valid web address.'; return; }
    $('go').disabled = true; $('go').textContent = 'Checking…';
    check(url).then(function () {
      save(url);
      msg.className = 'msg ok'; msg.textContent = 'Connected! Opening the system…';
      if (url.indexOf('http://') === 0) msg.textContent += ' Note: the camera scanner needs an https:// address.';
      setTimeout(function () { open(url); }, 600);
    }).catch(function (e) {
      msg.className = 'msg err';
      msg.textContent = 'Could not connect to ' + url + '. Check the address and your internet connection. (' + (e.name === 'AbortError' ? 'timed out' : e.message) + ')';
    }).then(function () { $('go').disabled = false; $('go').textContent = 'Connect'; });
  });
  $('retry').addEventListener('click', start);
  $('change').addEventListener('click', function () { $('url').value = saved(); show('setup'); });

  var v = /BuildForceAndroid\/([\d.]+)/.exec(navigator.userAgent);
  $('ver').textContent = v ? 'App version ' + v[1] : '';
  start();
})();
