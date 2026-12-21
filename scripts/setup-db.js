#!/usr/bin/env node
/**
 * Applies supabase/schema.sql to the database in DATABASE_URL.
 * (Alternative: paste the file into Supabase Dashboard → SQL Editor and click Run.)
 *   npm run db:setup
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env.local') });
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../server/lib/db');

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'schema.sql'), 'utf8');
  await db.query(sql);
  console.log('✔ Schema applied (tables, RLS policies, storage buckets, default data).');
  await db.getPool().end();
})().catch((e) => { console.error('✖ Failed:', e.message); process.exit(1); });
