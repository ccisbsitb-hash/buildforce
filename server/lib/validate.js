'use strict';
/**
 * Minimal server-side validator. Usage:
 *   const data = validate(req.body, { name: { type: 'string', required: true, max: 80 }, ... })
 * Unknown fields are dropped. Throws HTTP 400 with per-field messages.
 */
const { bad } = require('./errors');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validate(input, spec, { partial = false } = {}) {
  const src = input || {};
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(spec)) {
    let v = src[key];
    const label = rule.label || key.replace(/_/g, ' ');
    if (v === undefined) {
      if (partial) continue;
      if (rule.default !== undefined) { out[key] = rule.default; continue; }
    }
    if (typeof v === 'string' && rule.type !== 'raw') v = v.trim();
    const empty = v === undefined || v === null || v === '';
    if (empty) {
      if (rule.required) errors[key] = `${cap(label)} is required`;
      else out[key] = rule.type === 'bool' ? false : (rule.emptyAs !== undefined ? rule.emptyAs : null);
      continue;
    }
    switch (rule.type) {
      case 'string':
        v = String(v);
        if (rule.max && v.length > rule.max) errors[key] = `${cap(label)} must be at most ${rule.max} characters`;
        if (rule.min && v.length < rule.min) errors[key] = `${cap(label)} must be at least ${rule.min} characters`;
        if (rule.pattern && !rule.pattern.test(v)) errors[key] = rule.patternMsg || `${cap(label)} is invalid`;
        break;
      case 'int':
      case 'number': {
        const n = Number(v);
        if (!Number.isFinite(n) || (rule.type === 'int' && !Number.isInteger(n))) { errors[key] = `${cap(label)} must be a number`; break; }
        if (rule.min !== undefined && n < rule.min) errors[key] = `${cap(label)} must be at least ${rule.min}`;
        if (rule.max !== undefined && n > rule.max) errors[key] = `${cap(label)} must be at most ${rule.max}`;
        v = rule.type === 'number' ? Math.round(n * 100) / 100 : n;
        break;
      }
      case 'bool':
        v = v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
        break;
      case 'date':
        if (!DATE_RE.test(v) || isNaN(Date.parse(v))) errors[key] = `${cap(label)} must be a valid date`;
        break;
      case 'time':
        if (!TIME_RE.test(String(v).slice(0, 5))) errors[key] = `${cap(label)} must be a valid time (HH:MM)`;
        else v = String(v).slice(0, 5);
        break;
      case 'enum':
        if (!rule.values.includes(v)) errors[key] = `${cap(label)} must be one of: ${rule.values.join(', ')}`;
        break;
      case 'intArray':
        if (!Array.isArray(v) || v.some((x) => !Number.isInteger(Number(x)))) errors[key] = `${cap(label)} is invalid`;
        else v = v.map(Number);
        break;
      case 'raw':
        break;
      default:
        throw new Error('Unknown rule type ' + rule.type);
    }
    out[key] = v;
  }
  if (Object.keys(errors).length) throw bad(Object.values(errors)[0], errors);
  return out;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const idParam = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad('Invalid id');
  return n;
};
module.exports = { validate, idParam, DATE_RE };
