#!/usr/bin/env node
/** Copies browser libraries from node_modules into public/vendor (committed, so Vercel needs no build step). */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'public', 'vendor');
fs.mkdirSync(out, { recursive: true });
const files = {
  'supabase.js': 'node_modules/@supabase/supabase-js/dist/umd/supabase.js',
  'chart.umd.min.js': 'node_modules/chart.js/dist/chart.umd.min.js',
  'html5-qrcode.min.js': 'node_modules/html5-qrcode/html5-qrcode.min.js',
};
for (const [name, src] of Object.entries(files)) {
  fs.copyFileSync(path.join(root, src), path.join(out, name));
  console.log('copied', name);
}
