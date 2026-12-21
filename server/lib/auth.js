'use strict';
/**
 * Authentication & role-based access control.
 * The browser signs in with Supabase Auth and sends the access token as
 * "Authorization: Bearer <jwt>". We verify the JWT signature (JWKS for new
 * Supabase projects, or the legacy HS256 JWT secret), then load the profile
 * to get the role. Deactivated accounts are rejected immediately.
 */
// jose v6 is an ES module: load it with import() so the function also starts on runtimes without require(esm).
let josePromise = null;
const loadJose = () => (josePromise ||= import('jose'));
const db = require('./db');
const { HttpError } = require('./errors');

let jwks = null;
function getJwks({ createRemoteJWKSet }) {
  if (!jwks) jwks = createRemoteJWKSet(new URL(`${process.env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`));
  return jwks;
}

async function verifyToken(token) {
  const jose = await loadJose();
  const { jwtVerify, decodeProtectedHeader } = jose;
  const { alg } = decodeProtectedHeader(token);
  if (alg === 'HS256') {
    const secret = process.env.SUPABASE_JWT_SECRET;
    if (!secret) throw new Error('HS256 token but SUPABASE_JWT_SECRET is not configured');
    return (await jwtVerify(token, new TextEncoder().encode(secret), { audience: 'authenticated' })).payload;
  }
  return (await jwtVerify(token, getJwks(jose), { audience: 'authenticated' })).payload;
}

async function authenticate(req, _res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Please sign in'));
  let payload;
  try {
    payload = await verifyToken(token);
  } catch {
    return next(new HttpError(401, 'Your session has expired. Please sign in again.'));
  }
  const profile = await db.one(
    `SELECT p.id, p.username, p.full_name, p.role, p.employee_id, p.is_active
       FROM profiles p WHERE p.id = $1`, [payload.sub]);
  if (!profile) return next(new HttpError(403, 'No profile is linked to this account. Ask the owner to set up your access.'));
  if (!profile.is_active) return next(new HttpError(403, 'Your account has been deactivated.'));
  req.user = profile;
  next();
}

const ROLE_RANK = { worker: 1, admin: 2, super_admin: 3 };
/** requireRole('admin') allows admin and super_admin; requireRole('super_admin') only the owner. */
const requireRole = (min) => (req, _res, next) => {
  if (!req.user || ROLE_RANK[req.user.role] < ROLE_RANK[min]) return next(new HttpError(403, 'You do not have permission to do this'));
  next();
};
const isStaff = (u) => u && (u.role === 'admin' || u.role === 'super_admin');

module.exports = { authenticate, requireRole, isStaff, verifyToken };
