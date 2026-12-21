'use strict';
/** Time helpers. The company runs on Asia/Manila time (UTC+8, no daylight saving). */
const TZ = 'Asia/Manila';
const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short',
});
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Local (Manila) parts of an instant. */
function local(date = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(date)).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    minutes: Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60,
    weekday: WD[p.weekday],
  };
}
const today = () => local().date;

/** Convert a Manila local date + 'HH:MM' into a UTC Date. */
function toUtc(dateStr, timeStr = '00:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const l = local(guess);
  const [ly, lm, ld] = l.date.split('-').map(Number);
  const offset = Date.UTC(ly, lm - 1, ld, 0, 0) + Math.round(l.minutes) * 60000 - guess;
  return new Date(guess - offset);
}

const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const weekday = (dateStr) => new Date(dateStr + 'T00:00:00Z').getUTCDay();
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function eachDay(start, end) {
  const out = []; for (let d = start; d <= end; d = addDays(d, 1)) out.push(d); return out;
}
function startOfWeek(dateStr) { return addDays(dateStr, -((weekday(dateStr) + 6) % 7)); } // Monday
function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('en-PH', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
}
function fmtDateTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('en-PH', { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function fmtDate(d) {
  if (!d) return '';
  return new Date(String(d).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-PH', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}
function age(birthday) {
  if (!birthday) return null;
  const t = today(); const [y, m, d] = birthday.split('-').map(Number); const [ty, tm, td] = t.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}
module.exports = { TZ, local, today, toUtc, hm, weekday, addDays, eachDay, startOfWeek, fmtTime, fmtDateTime, fmtDate, age };
