'use strict';
class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (msg, details) => new HttpError(400, msg, details);
const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
const forbidden = (msg = 'You do not have permission to do this') => new HttpError(403, msg);
const conflict = (msg) => new HttpError(409, msg);
module.exports = { HttpError, bad, notFound, forbidden, conflict };
