'use strict';
/**
 * Login accounts (Supabase Auth users + profiles).
 *  - SUPER ADMIN: create/manage admin & super admin accounts, change roles.
 *  - ADMIN: create worker accounts and reset worker passwords only.
 */
const router = require('express').Router();
const db = require('../lib/db');
const audit = require('../lib/audit');
const settingsLib = require('../lib/settings');
const { validate } = require('../lib/validate');
const { bad, forbidden, notFound, conflict } = require('../lib/errors');
const { admin, usernameToEmail } = require('../lib/supabase');

const USERNAME = { type: 'string', required: true, pattern: /^[a-z0-9._-]{3,40}$/i, patternMsg: 'Username: 3-40 letters, numbers, dot, dash or underscore' };
const ROLES = ['super_admin', 'admin', 'worker'];

function assertCanManageRole(req, role) {
  if (role !== 'worker' && req.user.role !== 'super_admin') throw forbidden('Only the Super Admin / Owner can manage administrator accounts');
}

async function createAccount(req, { username, password, role, full_name, employee_id }) {
  assertCanManageRole(req, role);
  const sec = await settingsLib.get('security');
  username = String(username || '').trim().replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('Username: 3-40 letters, numbers, dot, dash or underscore');
  if (!password || password.length < sec.min_password_length) throw bad(`Password must be at least ${sec.min_password_length} characters`);
  if (password.length > 72) throw bad('Password is too long');
  if (role === 'worker' && !employee_id) throw bad('Worker accounts must be linked to an employee');
  if (await db.one('SELECT 1 FROM profiles WHERE username = $1', [username])) throw conflict('That username is already taken');
  if (employee_id && (await db.one('SELECT 1 FROM profiles WHERE employee_id = $1', [employee_id]))) throw conflict('This employee already has a login account');
  const { data, error } = await admin().auth.admin.createUser({
    email: usernameToEmail(username), password, email_confirm: true, user_metadata: { username, full_name },
  });
  if (error) throw bad(error.message.includes('already') ? 'That username is already registered in Supabase Auth' : error.message);
  try {
    const p = await db.one(
      `INSERT INTO profiles (id, username, full_name, role, employee_id) VALUES ($1,$2,$3,$4,$5) RETURNING id, username, full_name, role, employee_id, is_active, created_at`,
      [data.user.id, username, full_name, role, employee_id || null]);
    await audit.log(req, 'account.create', 'profile', p.id, `Created ${role.replace('_', ' ')} account "${username}" for ${full_name}`, { newValues: { username, role, employee_id } });
    return p;
  } catch (e) {
    await admin().auth.admin.deleteUser(data.user.id).catch(() => {});
    throw e;
  }
}

router.get('/', async (req, res) => {
  const where = req.user.role === 'super_admin' ? '' : `WHERE p.role = 'worker'`;
  res.json(await db.many(
    `SELECT p.id, p.username, p.full_name, p.role, p.employee_id, p.is_active, p.last_login_at, p.created_at, e.employee_code
       FROM profiles p LEFT JOIN employees e ON e.id = p.employee_id ${where} ORDER BY p.role, p.full_name`));
});

router.post('/', async (req, res) => {
  const d = validate(req.body, {
    username: USERNAME, password: { type: 'string', required: true }, role: { type: 'enum', values: ROLES, required: true },
    full_name: { type: 'string', required: true, max: 120 }, employee_id: { type: 'int', min: 1 },
  });
  res.status(201).json(await createAccount(req, d));
});

async function loadTarget(req, id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw bad('Invalid account id');
  const p = await db.one('SELECT * FROM profiles WHERE id = $1', [id]);
  if (!p) throw notFound('Account');
  assertCanManageRole(req, p.role);
  return p;
}

router.patch('/:id', async (req, res) => {
  const p = await loadTarget(req, req.params.id);
  const d = validate(req.body, {
    full_name: { type: 'string', max: 120 }, role: { type: 'enum', values: ROLES }, is_active: { type: 'bool' }, username: { ...USERNAME, required: false },
  }, { partial: true });
  if (d.role) assertCanManageRole(req, d.role);
  if (d.role === 'worker' && !p.employee_id) throw bad('A worker account must be linked to an employee');
  if (p.id === req.user.id && (d.is_active === false || (d.role && d.role !== p.role))) throw bad('You cannot deactivate or change the role of your own account');
  if (p.role === 'super_admin' && (d.is_active === false || (d.role && d.role !== 'super_admin'))) {
    const n = await db.one(`SELECT COUNT(*)::int n FROM profiles WHERE role = 'super_admin' AND is_active`);
    if (n.n <= 1) throw bad('There must be at least one active Super Admin');
  }
  if (d.username) {
    d.username = d.username.toLowerCase();
    if (d.username !== p.username) {
      if (await db.one('SELECT 1 FROM profiles WHERE username = $1', [d.username])) throw conflict('That username is already taken');
      const { error } = await admin().auth.admin.updateUserById(p.id, { email: usernameToEmail(d.username), email_confirm: true });
      if (error) throw bad(error.message);
    }
  }
  const keys = Object.keys(d);
  if (!keys.length) return res.json(p);
  const row = await db.one(`UPDATE profiles SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id, username, full_name, role, employee_id, is_active`, [p.id, ...keys.map((k) => d[k])]);
  const df = audit.diff(p, d);
  const action = df.changed.includes('role') || df.changed.includes('is_active') ? 'account.permission_change' : 'account.update';
  await audit.log(req, action, 'profile', p.id, `Updated account "${row.username}": ${df.changed.join(', ')}`, { oldValues: df.oldValues, newValues: df.newValues });
  res.json(row);
});

router.post('/:id/reset-password', async (req, res) => {
  const p = await loadTarget(req, req.params.id);
  const sec = await settingsLib.get('security');
  const d = validate(req.body, { password: { type: 'string', required: true, min: sec.min_password_length, max: 72 } });
  const { error } = await admin().auth.admin.updateUserById(p.id, { password: d.password });
  if (error) throw bad(error.message);
  await audit.log(req, 'account.reset_password', 'profile', p.id, `Reset password of account "${p.username}"`);
  res.json({ ok: true });
});

router.delete('/:id', async (req, res) => {
  const p = await loadTarget(req, req.params.id);
  if (p.id === req.user.id) throw bad('You cannot delete your own account');
  if (p.role === 'super_admin') {
    const n = await db.one(`SELECT COUNT(*)::int n FROM profiles WHERE role = 'super_admin' AND is_active`);
    if (n.n <= 1) throw bad('There must be at least one active Super Admin');
  }
  const { error } = await admin().auth.admin.deleteUser(p.id);
  if (error) throw bad(error.message);
  await db.query('DELETE FROM profiles WHERE id = $1', [p.id]); // cascades from auth.users too
  await audit.log(req, 'account.delete', 'profile', p.id, `Deleted account "${p.username}" (${p.role})`);
  res.json({ ok: true });
});

module.exports = router;
module.exports.createAccount = createAccount;
