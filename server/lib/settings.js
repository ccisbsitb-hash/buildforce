'use strict';
const db = require('./db');

const DEFAULTS = {
  company: {
    name: 'BuildForce Construction', logo_url: null, address: '', contact_number: '', email: '',
    registration: '', tin: '',
  },
  attendance: {
    time_in: '07:00', time_out: '16:00', break_minutes: 60, grace_minutes: 15, required_hours: 8,
    half_day_threshold_hours: 5,     // worked less than this => half day (0.5 paid day)
    rest_days: [0],                  // Sunday
    overtime_enabled: true,
    overtime_min_minutes: 30,        // extra time below this is not overtime
    overtime_requires_approval: true,// OT is only paid after an admin approves it
    scan_cooldown_seconds: 60,       // blocks accidental double scans
    max_shift_hours: 20,             // an open TIME IN older than this cannot be timed out by scanning
    scanner_mode: 'auto',            // auto | time_in | time_out
  },
  payroll: {
    schedule: 'weekly',              // daily | weekly | semi_monthly | monthly
    default_daily_wage: 695,
    default_overtime_multiplier: 1.25,
    regular_holiday_multiplier: 2.0,
    special_holiday_multiplier: 1.3,
    default_allowance_per_day: 0,
    default_deduction_per_payroll: 0,
    default_deduction_label: '',
    late_deduction_enabled: false,
    undertime_deduction_enabled: false,
    pay_approved_paid_leave: true,
  },
  security: {
    session_timeout_minutes: 120,
    min_password_length: 8,
    worker_can_request_leave: true,
    worker_can_download_payslips: true,
  },
  codes: { id_prefix: 'CW', id_card_style: 'official' }, // id_card_style: official | modern | classic | landscape
  mobile: {
    github_repo: '',                 // e.g. mycompany/buildforce
    apk_asset_name: 'buildforce.apk',
    apk_download_url: '',            // optional manual override
    latest_check_at: null,
  },
  backup: { last_backup_at: null, reminder_days: 7 },
};

async function getAll(conn = db) {
  const rows = await conn.many('SELECT key, value FROM company_settings');
  const out = JSON.parse(JSON.stringify(DEFAULTS));
  for (const r of rows) if (out[r.key]) out[r.key] = { ...out[r.key], ...r.value };
  return out;
}
async function get(key, conn = db) {
  const r = await conn.one('SELECT value FROM company_settings WHERE key = $1', [key]);
  return { ...DEFAULTS[key], ...(r ? r.value : {}) };
}
async function set(key, value, userId, conn = db) {
  if (!DEFAULTS[key]) throw new Error('Unknown settings section ' + key);
  const merged = { ...(await get(key, conn)), ...value };
  await conn.query(
    `INSERT INTO company_settings (key, value, updated_by) VALUES ($1,$2,$3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`,
    [key, JSON.stringify(merged), userId || null]);
  return merged;
}
module.exports = { DEFAULTS, getAll, get, set };
