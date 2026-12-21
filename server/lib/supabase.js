'use strict';
/**
 * Server-side Supabase admin client (service role). NEVER sent to the browser.
 * Used for: creating/updating Auth users and uploading files to Storage.
 */
const { createClient } = require('@supabase/supabase-js');

let client = null;
function admin() {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured');
  client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return client;
}

const EMAIL_DOMAIN = () => process.env.AUTH_EMAIL_DOMAIN || 'accounts.buildforce.local';
/** Workers log in with a username; Supabase Auth needs an e-mail, so we map username -> username@domain. */
const usernameToEmail = (u) => (u.includes('@') ? u.toLowerCase() : `${u.toLowerCase()}@${EMAIL_DOMAIN()}`);

const BUCKET_PHOTOS = 'employee-photos';
const BUCKET_ASSETS = 'company-assets';

async function uploadImage(bucket, path, dataUrl) {
  const m = /^data:(image\/(jpeg|png|webp));base64,(.+)$/.exec(dataUrl || '');
  if (!m) { const e = new Error('Image must be a JPEG, PNG or WEBP'); e.status = 400; throw e; }
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > 2 * 1024 * 1024) { const e = new Error('Image is larger than 2 MB'); e.status = 400; throw e; }
  const { error } = await admin().storage.from(bucket).upload(path, buf, { contentType: m[1], upsert: true });
  if (error) throw new Error('Storage upload failed: ' + error.message);
  return path;
}
async function removeFile(bucket, path) {
  if (!path) return;
  await admin().storage.from(bucket).remove([path]).catch(() => {});
}
/** Batch signed URLs for private photos: returns { path: url } */
async function signedUrls(paths, expires = 3600) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const { data, error } = await admin().storage.from(BUCKET_PHOTOS).createSignedUrls(list, expires);
  if (error) { console.error('[storage] sign failed', error.message); return {}; }
  const out = {};
  for (const d of data || []) if (d.signedUrl) out[d.path] = d.signedUrl;
  return out;
}
function publicUrl(bucket, path) {
  return admin().storage.from(bucket).getPublicUrl(path).data.publicUrl;
}
/** Download a private photo as a Buffer (for PDFs / ID cards). */
async function downloadPhoto(path) {
  if (!path) return null;
  const { data, error } = await admin().storage.from(BUCKET_PHOTOS).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}
/** Attach photo_url to employee-like rows having photo_path */
async function withPhotoUrls(rows, key = 'photo_path') {
  const urls = await signedUrls(rows.map((r) => r[key]));
  for (const r of rows) r.photo_url = r[key] ? urls[r[key]] || null : null;
  return rows;
}

module.exports = { admin, usernameToEmail, EMAIL_DOMAIN, uploadImage, removeFile, signedUrls, publicUrl, downloadPhoto, withPhotoUrls, BUCKET_PHOTOS, BUCKET_ASSETS };
