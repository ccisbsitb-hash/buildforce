'use strict';
/**
 * Android APK distribution through GitHub Releases.
 *  - Stable download link: https://github.com/<owner>/<repo>/releases/latest/download/<asset>
 *  - Latest version info:  GET https://api.github.com/repos/<owner>/<repo>/releases/latest
 * Versions found are stored in app_versions so the app can show "Update available".
 */
const db = require('../lib/db');
const settingsLib = require('../lib/settings');

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const cleanVersion = (tag) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(tag || ''); return m ? `${m[1]}.${m[2]}.${m[3]}` : null; };
function compareVersions(a, b) {
  const pa = String(a || '0.0.0').split('.').map(Number), pb = String(b || '0.0.0').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1; }
  return 0;
}
function stableDownloadUrl(mobile) {
  if (mobile.apk_download_url) return mobile.apk_download_url;
  if (mobile.github_repo && REPO_RE.test(mobile.github_repo)) return `https://github.com/${mobile.github_repo}/releases/latest/download/${mobile.apk_asset_name || 'buildforce.apk'}`;
  return null;
}

/** Ask GitHub for the latest release and store it. Returns the stored version row (or throws). */
async function syncLatest() {
  const mobile = await settingsLib.get('mobile');
  if (!mobile.github_repo || !REPO_RE.test(mobile.github_repo)) {
    const e = new Error('Set the GitHub repository (owner/repo) in Mobile Application settings first'); e.status = 400; throw e;
  }
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'buildforce-app', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await fetch(`https://api.github.com/repos/${mobile.github_repo}/releases/latest`, { headers, signal: AbortSignal.timeout(8000) });
  if (r.status === 404) { const e = new Error('No published release was found in that GitHub repository'); e.status = 404; throw e; }
  if (!r.ok) { const e = new Error(`GitHub API error (${r.status})`); e.status = 502; throw e; }
  const rel = await r.json();
  const version = cleanVersion(rel.tag_name || rel.name);
  if (!version) { const e = new Error(`Release tag "${rel.tag_name}" must contain a version like v1.2.0`); e.status = 422; throw e; }
  const assets = rel.assets || [];
  const asset = assets.find((a) => a.name === mobile.apk_asset_name) || assets.find((a) => a.name.endsWith('.apk'));
  if (!asset) { const e = new Error('The latest release has no .apk file attached'); e.status = 422; throw e; }
  const row = await db.one(
    `INSERT INTO app_versions (version, release_notes, apk_url, file_size, released_at, source)
     VALUES ($1,$2,$3,$4,$5,'github')
     ON CONFLICT (version) DO UPDATE SET release_notes = EXCLUDED.release_notes, apk_url = EXCLUDED.apk_url,
        file_size = EXCLUDED.file_size, released_at = EXCLUDED.released_at RETURNING *`,
    [version, (rel.body || '').slice(0, 4000), asset.browser_download_url, asset.size, rel.published_at || new Date()]);
  await settingsLib.set('mobile', { latest_check_at: new Date().toISOString() });
  return row;
}

async function latestStored() {
  const rows = await db.many('SELECT * FROM app_versions');
  rows.sort((a, b) => compareVersions(b.version, a.version));
  return rows[0] || null;
}

module.exports = { syncLatest, latestStored, compareVersions, stableDownloadUrl, REPO_RE };
