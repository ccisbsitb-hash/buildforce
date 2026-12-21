#!/usr/bin/env node
/**
 * Creates the first SUPER ADMIN / OWNER account.
 *   npm run create-owner -- --username owner --password "StrongPass123" --name "Juan Dela Cruz"
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env.local') });
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../server/lib/db');
const { admin, usernameToEmail } = require('../server/lib/supabase');

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : null; };
(async () => {
  const username = (arg('username') || '').toLowerCase();
  const password = arg('password');
  const name = arg('name') || 'Company Owner';
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !password || password.length < 8) {
    console.log('Usage: npm run create-owner -- --username owner --password "AtLeast8Chars" --name "Full Name"');
    process.exit(1);
  }
  const { data, error } = await admin().auth.admin.createUser({ email: usernameToEmail(username), password, email_confirm: true, user_metadata: { username, full_name: name } });
  if (error) throw new Error(error.message);
  await db.query(`INSERT INTO profiles (id, username, full_name, role) VALUES ($1,$2,$3,'super_admin')`, [data.user.id, username, name]);
  console.log(`✔ Super Admin "${username}" created. Sign in with username "${username}".`);
  await db.getPool().end();
})().catch((e) => { console.error('✖ Failed:', e.message); process.exit(1); });
