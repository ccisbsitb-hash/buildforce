'use strict';
/**
 * BuildForce API — a single Express app that runs as ONE Vercel Serverless Function
 * (api/index.js) and also locally (server/local.js). Every route validates input
 * server-side and enforces role-based access.
 */
const express = require('express');
const { HttpError } = require('./lib/errors');
const { authenticate, requireRole } = require('./lib/auth');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// --- security headers ---
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// --- CORS: same-origin web app + Capacitor Android app origins + optional extra origins ---
const extraOrigins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const ALLOWED = new Set(['https://localhost', 'http://localhost', 'capacitor://localhost', ...extraOrigins]);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Device-Name');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

app.use(express.json({ limit: '25mb' }));

// --- public routes ---
app.use('/api', require('./routes/public'));

// --- authenticated routes ---
app.use('/api', authenticate);
app.use('/api/me', require('./routes/me'));
app.use('/api/dashboard', requireRole('admin'), require('./routes/dashboard'));
app.use('/api/employees', requireRole('admin'), require('./routes/employees'));
app.use('/api/positions', requireRole('admin'), require('./routes/positions'));
app.use('/api/schedules', requireRole('admin'), require('./routes/schedules'));
app.use('/api/holidays', requireRole('admin'), require('./routes/holidays'));
app.use('/api/attendance', requireRole('admin'), require('./routes/attendance'));
app.use('/api/projects', requireRole('admin'), require('./routes/projects'));
app.use('/api/payroll', requireRole('admin'), require('./routes/payroll'));
app.use('/api/cash-advances', requireRole('admin'), require('./routes/cashAdvances'));
app.use('/api/leaves', requireRole('admin'), require('./routes/leaves'));
app.use('/api/reports', requireRole('admin'), require('./routes/reports'));
app.use('/api/announcements', requireRole('admin'), require('./routes/announcements'));
app.use('/api/accounts', requireRole('admin'), require('./routes/accounts'));
app.use('/api/settings', requireRole('admin'), require('./routes/settings'));
app.use('/api/mobile', requireRole('admin'), require('./routes/mobile'));
app.use('/api/activity-logs', requireRole('super_admin'), require('./routes/activityLogs'));
app.use('/api/backup', requireRole('super_admin'), require('./routes/backup'));

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'API endpoint not found')));

// --- error handler ---
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  let status = err.status || 500;
  let message = err.message || 'Server error';
  if (err.type === 'entity.too.large') { status = 413; message = 'Upload is too large'; }
  else if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON body'; }
  else if (err.code === '23505') { status = 409; message = uniqueMessage(err); }
  else if (err.code === '23503') { status = 409; message = 'This record is linked to other records and cannot be changed or deleted.'; }
  else if (err.code === '23514') { status = 400; message = 'Invalid value: ' + (err.constraint || 'check failed'); }
  else if (err.code === '23P01') { status = 409; message = 'Duplicate payroll prevented: overlapping payroll period for the same worker.'; }
  else if (err.code === '22P02' || err.code === '22007' || err.code === '22008') { status = 400; message = 'Invalid input value'; }
  if (status >= 500) { console.error('[api]', req.method, req.originalUrl, err); 
    if (process.env.NODE_ENV === 'production') {
      // Only the Super Admin sees the technical reason (helps fixing problems without opening server logs).
      const why = req.user && req.user.role === 'super_admin' ? ` [${String(err.message || err).slice(0, 300)}]` : '';
      message = 'Something went wrong on the server. Please try again.' + why;
    }
  }
  res.status(status).json({ error: message, details: err.details });
});

function uniqueMessage(err) {
  const c = err.constraint || '';
  if (c.includes('attendance_employee_date')) return 'This worker already has an attendance record for that date.';
  if (c.includes('active_assignment')) return 'This worker is already assigned to another active project.';
  if (c.includes('username')) return 'That username is already taken.';
  if (c.includes('payroll_employee')) return 'This worker is already in this payroll.';
  if (c.includes('holiday_date')) return 'A holiday already exists on that date.';
  if (c.includes('name')) return 'That name already exists.';
  return 'Duplicate record.';
}

module.exports = app;
