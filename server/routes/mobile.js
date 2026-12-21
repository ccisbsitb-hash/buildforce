'use strict';
/** Mobile Application / APK Installation (GitHub Releases). */
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate, idParam } = require('../lib/validate');
const { requireRole } = require('../lib/auth');
const { notFound } = require('../lib/errors');
const github = require('../services/github');

router.get('/', async (_req, res) => {
  const mobile = await settingsLib.get('mobile');
  const versions = await db.many('SELECT * FROM app_versions');
  versions.sort((a, b) => github.compareVersions(b.version, a.version));
  res.json({ settings: mobile, latest: versions[0] || null, versions, download_url: github.stableDownloadUrl(mobile) || (versions[0] && versions[0].apk_url) || null });
});

router.post('/check', async (req, res) => {
  const before = await github.latestStored();
  const latest = await github.syncLatest();
  const isNew = !before || github.compareVersions(latest.version, before.version) > 0;
  if (isNew) await audit.log(req, 'mobile.new_version', 'app_version', latest.id, `Found Android app v${latest.version} on GitHub Releases`);
  res.json({ latest, is_new: isNew });
});

router.post('/versions', requireRole('super_admin'), async (req, res) => {
  const d = validate(req.body, {
    version: { type: 'string', required: true, pattern: /^\d+\.\d+\.\d+$/, patternMsg: 'Version must look like 1.2.0' },
    apk_url: { type: 'string', required: true, max: 500, pattern: /^https:\/\/\S+$/, patternMsg: 'APK URL must start with https://' },
    file_size: { type: 'int', min: 0 }, release_notes: { type: 'string', max: 4000 }, released_at: { type: 'date' },
  });
  const row = await db.one(
    `INSERT INTO app_versions (version, apk_url, file_size, release_notes, released_at, source) VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, NOW()),'manual')
     ON CONFLICT (version) DO UPDATE SET apk_url = EXCLUDED.apk_url, file_size = EXCLUDED.file_size, release_notes = EXCLUDED.release_notes RETURNING *`,
    [d.version, d.apk_url, d.file_size, d.release_notes, d.released_at]);
  await audit.log(req, 'mobile.version_add', 'app_version', row.id, `Registered Android app v${d.version}`);
  res.status(201).json(row);
});

router.delete('/versions/:id', requireRole('super_admin'), async (req, res) => {
  const row = await db.one('DELETE FROM app_versions WHERE id = $1 RETURNING *', [idParam(req.params.id)]);
  if (!row) throw notFound('Version');
  await audit.log(req, 'mobile.version_delete', 'app_version', row.id, `Removed Android app v${row.version} from the list`);
  res.json({ ok: true });
});

module.exports = router;
