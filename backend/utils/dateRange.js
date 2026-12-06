'use strict';

// Calendar helpers for reports and dashboards (Phase 2, H4).
// "Today" and "this month" are the plant's local dates (Asia/Kolkata by
// default; override with BUSINESS_TIMEZONE), not UTC: a batch logged at
// 01:00 IST belongs to that IST day.
// Boundaries are computed here and passed to SQL as 'YYYY-MM-DD' parameters,
// so the same query works on PostgreSQL and SQLite (no date('now', ...)).

const TIME_ZONE = process.env.BUSINESS_TIMEZONE || 'Asia/Kolkata';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function todayLocal(now = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function currentMonthLocal(now = new Date()) {
  return todayLocal(now).slice(0, 7);
}

// Adds whole days to a 'YYYY-MM-DD' date (calendar arithmetic, no time zone).
function addDays(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

// 'YYYY-MM' → { start: 'YYYY-MM-01', end: first day of next month } (end exclusive).
function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  return { start, end };
}

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidMonth(value) {
  return typeof value === 'string' && MONTH_RE.test(value);
}

module.exports = {
  TIME_ZONE,
  todayLocal,
  currentMonthLocal,
  addDays,
  monthRange,
  isValidDate,
  isValidMonth,
};
