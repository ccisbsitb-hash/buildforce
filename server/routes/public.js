'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const settingsLib = require('../lib/settings');
const github = require('../services/github');
const codes = require('../services/codes');
const { EMAIL_DOMAIN } = require('../lib/supabase');

// Public, non-sensitive configuration for the browser (anon key is designed to be public).
router.get('/config', async (_req, res) => {
  let company = { name: 'BuildForce Construction', logo_url: null };
  let security = settingsLib.DEFAULTS.security;
  try { const all = await settingsLib.getAll(); company = { name: all.company.name, logo_url: all.company.logo_url }; security = all.security; } catch (e) { console.error('[config]', e.message); }
  res.json({
    supabaseUrl: process.env.SUPABASE_URL || null,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
    emailDomain: EMAIL_DOMAIN(),
    company,
    sessionTimeoutMinutes: security.session_timeout_minutes,
    timezone: 'Asia/Manila',
    currency: 'PHP',
  });
});

router.get('/health', async (_req, res) => {
  try { await db.query('SELECT 1'); res.json({ ok: true, db: 'up' }); } catch (e) { res.status(503).json({ ok: false, db: 'down', error: e.message }); }
});

// Latest Android app version (used by the app to show "Update available" even before login)
router.get('/app-version', async (_req, res) => {
  const mobile = await settingsLib.get('mobile');
  const latest = await github.latestStored();
  res.json({
    latest: latest ? { version: latest.version, released_at: latest.released_at, file_size: latest.file_size, release_notes: latest.release_notes, apk_url: latest.apk_url } : null,
    download_url: github.stableDownloadUrl(mobile) || (latest && latest.apk_url) || null,
  });
});

// QR code that points to the APK download link (scan with a phone to download)
router.get('/app-download-qr.png', async (_req, res) => {
  const mobile = await settingsLib.get('mobile');
  const latest = await github.latestStored();
  const url = github.stableDownloadUrl(mobile) || (latest && latest.apk_url);
  if (!url) return res.status(404).json({ error: 'APK download link is not configured' });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.end(await codes.qrPng(url, 420));
});

module.exports = router;
