'use strict';
const router = require('express').Router();
const db = require('../lib/db');
const settingsLib = require('../lib/settings');
const github = require('../services/github');
const codes = require('../services/codes');
const crypto = require('crypto');
const { EMAIL_DOMAIN, admin, usernameToEmail } = require('../lib/supabase');
const audit = require('../lib/audit');
const { HttpError } = require('../lib/errors');

/** True while the system has no Super Admin yet (first-time setup). */
async function needsSetup(conn = db) {
  return !(await conn.one(`SELECT 1 FROM profiles WHERE role = 'super_admin' LIMIT 1`));
}

// Public, non-sensitive configuration for the browser (anon key is designed to be public).
router.get('/config', async (_req, res) => {
  let company = { name: 'BuildForce Construction', logo_url: null };
  let security = settingsLib.DEFAULTS.security;
  let setup = false;
  try { setup = await needsSetup(); } catch (e) { console.error('[config]', e.message); }
  try { const all = await settingsLib.getAll(); company = { name: all.company.name, logo_url: all.company.logo_url }; security = all.security; } catch (e) { console.error('[config]', e.message); }
  res.json({
    supabaseUrl: process.env.SUPABASE_URL || null,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
    emailDomain: EMAIL_DOMAIN(),
    company,
    sessionTimeoutMinutes: security.session_timeout_minutes,
    timezone: 'Asia/Manila',
    currency: 'PHP',
    needsSetup: setup,
    setupCodeRequired: setup && !!process.env.SETUP_CODE,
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

/**
 * First-time setup: create the Super Admin / Owner account from the browser.
 * Works ONLY while no Super Admin exists (checked under a lock, so two people cannot both
 * become owner). If the SETUP_CODE environment variable is set, the same code must be entered.
 */
router.post('/setup/owner', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  const fullName = String(b.full_name || '').trim();
  const companyName = String(b.company_name || '').trim();
  const password = String(b.password || '');
  if (!fullName || fullName.length > 120) throw new HttpError(400, 'Enter your full name');
  if (companyName.length > 150) throw new HttpError(400, 'Company name is too long');
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'Username: 3-40 letters, numbers, dot, dash or underscore');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (password.length > 72) throw new HttpError(400, 'Password is too long');
  if (process.env.SETUP_CODE) {
    const a = crypto.createHash('sha256').update(String(b.setup_code || '')).digest();
    const e = crypto.createHash('sha256').update(process.env.SETUP_CODE).digest();
    if (!crypto.timingSafeEqual(a, e)) throw new HttpError(403, 'Wrong setup code');
  }

  const email = usernameToEmail(username);
  let createdId = null;
  let profile;
  try {
    profile = await db.tx(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('buildforce-owner-setup'))`);
      if (!(await needsSetup(c))) throw new HttpError(409, 'The owner account already exists. Please sign in.');
      if (await c.one('SELECT 1 FROM profiles WHERE username = $1', [username])) throw new HttpError(409, 'That username is already taken');
      // A login left over from an earlier failed attempt (auth user without a profile) is removed first.
      const orphan = await c.one(`SELECT u.id FROM auth.users u LEFT JOIN profiles p ON p.id = u.id WHERE lower(u.email) = $1 AND p.id IS NULL`, [email]);
      if (orphan) await admin().auth.admin.deleteUser(orphan.id);
      const { data, error } = await admin().auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { username, full_name: fullName },
      });
      if (error) throw new HttpError(400, /already/i.test(error.message) ? 'That username is already registered. Choose another username.' : error.message);
      createdId = data.user.id;
      const p = await c.one(`INSERT INTO profiles (id, username, full_name, role) VALUES ($1,$2,$3,'super_admin') RETURNING id, username, full_name, role`,
        [createdId, username, fullName]);
      if (companyName) await settingsLib.set('company', { name: companyName }, p.id, c);
      await audit.log({ headers: req.headers, socket: req.socket, user: p }, 'account.setup_owner', 'profile', p.id, `First-time setup: created Super Admin account "${username}" for ${fullName}`, { conn: c });
      return p;
    });
  } catch (e) {
    // Remove the login only after the transaction has rolled back (it holds a lock on the auth user row).
    if (createdId) await admin().auth.admin.deleteUser(createdId).catch((err) => console.error('[setup] cleanup failed', err.message));
    throw e;
  }
  res.status(201).json({ ok: true, username: profile.username });
});

module.exports = router;
