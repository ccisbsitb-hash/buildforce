'use strict';
const router = require('express').Router();
const crypto = require('crypto');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate } = require('../lib/validate');
const { forbidden, bad } = require('../lib/errors');
const { requireRole } = require('../lib/auth');
const sb = require('../lib/supabase');

const SPECS = {
  company: {
    name: { type: 'string', required: true, max: 150 }, address: { type: 'string', max: 255 }, contact_number: { type: 'string', max: 50 },
    email: { type: 'string', max: 120, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, patternMsg: 'Email address is invalid' },
    registration: { type: 'string', max: 255 }, tin: { type: 'string', max: 40 },
  },
  attendance: {
    time_in: { type: 'time', required: true }, time_out: { type: 'time', required: true }, break_minutes: { type: 'int', min: 0, max: 240 },
    grace_minutes: { type: 'int', min: 0, max: 120 }, required_hours: { type: 'number', min: 1, max: 24 }, half_day_threshold_hours: { type: 'number', min: 1, max: 12 },
    rest_days: { type: 'intArray' }, overtime_enabled: { type: 'bool' }, overtime_min_minutes: { type: 'int', min: 0, max: 240 },
    overtime_requires_approval: { type: 'bool' }, scan_cooldown_seconds: { type: 'int', min: 5, max: 3600 }, max_shift_hours: { type: 'int', min: 8, max: 24 },
    scanner_mode: { type: 'enum', values: ['auto', 'time_in', 'time_out'] },
  },
  payroll: {
    schedule: { type: 'enum', values: ['daily', 'weekly', 'semi_monthly', 'monthly'] }, default_daily_wage: { type: 'number', min: 0, max: 100000 },
    default_overtime_multiplier: { type: 'number', min: 1, max: 5 }, regular_holiday_multiplier: { type: 'number', min: 1, max: 5 },
    special_holiday_multiplier: { type: 'number', min: 1, max: 5 }, default_allowance_per_day: { type: 'number', min: 0, max: 100000 },
    default_deduction_per_payroll: { type: 'number', min: 0, max: 100000 }, default_deduction_label: { type: 'string', max: 80 },
    late_deduction_enabled: { type: 'bool' }, undertime_deduction_enabled: { type: 'bool' }, pay_approved_paid_leave: { type: 'bool' },
  },
  security: {
    session_timeout_minutes: { type: 'int', min: 5, max: 1440 }, min_password_length: { type: 'int', min: 6, max: 32 },
    worker_can_request_leave: { type: 'bool' }, worker_can_download_payslips: { type: 'bool' },
  },
  codes: {
    id_prefix: { type: 'string', pattern: /^[A-Z]{1,5}$/, patternMsg: 'ID prefix must be 1-5 capital letters' },
    id_card_style: { type: 'enum', values: ['official', 'modern', 'classic', 'landscape'] },
  },
  mobile: {
    github_repo: { type: 'string', max: 140, pattern: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, patternMsg: 'Use the format owner/repository' },
    apk_asset_name: { type: 'string', max: 100, pattern: /^[\w.-]+\.apk$/, patternMsg: 'APK file name must end with .apk' },
    apk_download_url: { type: 'string', max: 500, pattern: /^https:\/\/\S+$/, patternMsg: 'Download URL must start with https://' },
  },
  backup: { reminder_days: { type: 'int', min: 1, max: 90 } },
};

router.get('/', async (_req, res) => res.json(await settingsLib.getAll()));

router.put('/:section', requireRole('super_admin'), async (req, res) => {
  const section = req.params.section;
  const spec = SPECS[section];
  if (!spec) throw bad('Unknown settings section');
  const d = validate(req.body, spec, { partial: true });
  if (section === 'attendance' && d.rest_days && d.rest_days.some((x) => x < 0 || x > 6)) throw bad('Rest days must be 0 (Sun) to 6 (Sat)');
  const old = await settingsLib.get(section);
  const saved = await settingsLib.set(section, d, req.user.id);
  const df = audit.diff(old, d);
  if (df.changed.length) await audit.log(req, 'settings.update', 'settings', section, `Changed ${section} settings: ${df.changed.join(', ')}`, df);
  res.json(saved);
});

router.post('/logo', requireRole('super_admin'), async (req, res) => {
  if (!req.body || !req.body.logo) throw bad('Logo image is required');
  const ext = /^data:image\/png/.test(req.body.logo) ? 'png' : /^data:image\/webp/.test(req.body.logo) ? 'webp' : 'jpg';
  const path = `logo/${crypto.randomUUID()}.${ext}`;
  await sb.uploadImage(sb.BUCKET_ASSETS, path, req.body.logo);
  const old = await settingsLib.get('company');
  const url = sb.publicUrl(sb.BUCKET_ASSETS, path);
  await settingsLib.set('company', { logo_url: url, logo_path: path }, req.user.id);
  if (old.logo_path) await sb.removeFile(sb.BUCKET_ASSETS, old.logo_path);
  await audit.log(req, 'settings.update', 'settings', 'company', 'Changed company logo');
  res.json({ logo_url: url });
});
router.delete('/logo', requireRole('super_admin'), async (req, res) => {
  const old = await settingsLib.get('company');
  await settingsLib.set('company', { logo_url: null, logo_path: null }, req.user.id);
  if (old.logo_path) await sb.removeFile(sb.BUCKET_ASSETS, old.logo_path);
  await audit.log(req, 'settings.update', 'settings', 'company', 'Removed company logo');
  res.json({ ok: true });
});

router.use((_req, _res, next) => next(forbidden()));
module.exports = router;
