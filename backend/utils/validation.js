'use strict';

// Shared input rules (Phase 1 security).
// Limits are well above the longest values found in production data, so
// existing records and normal use are unaffected.

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

const LIMITS = {
  name: 120,
  email: 254,
  address: 500,
  notes: 1000,
  phone: 20,
  gst: 15,
  description: 300,
  paymentMethod: 60,
  reason: 500,
};

// Bank UTR / UPI / cheque references: letters, digits, "_", "-", "/".
const PAYMENT_REFERENCE_RE = /^[A-Za-z0-9_\/-]{6,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Characters that never belong in names, addresses or references and are
// what HTML/script injection needs.
const FORBIDDEN_MARKUP_RE = /[<>]/;

/**
 * Policy for NEW or CHANGED passwords only. Login never applies it, so
 * existing shorter passwords keep working.
 * Returns an error message, or null when acceptable.
 */
function checkNewPassword(password) {
  if (typeof password !== 'string') return 'Password is required';
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters long`;
  return null;
}

/**
 * Validates an optional/required free-text field.
 * Returns { value, error }. value is trimmed, or null when empty and optional.
 */
function cleanText(raw, { field, max, required = false, allowMarkupChars = false }) {
  if (raw === undefined || raw === null || raw === '') {
    return required ? { value: null, error: `${field} is required` } : { value: null, error: null };
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { value: null, error: `${field} must be text` };
  }
  const value = String(raw).trim();
  if (!value) {
    return required ? { value: null, error: `${field} is required` } : { value: null, error: null };
  }
  if (value.length > max) return { value: null, error: `${field} must be at most ${max} characters` };
  if (!allowMarkupChars && FORBIDDEN_MARKUP_RE.test(value)) {
    return { value: null, error: `${field} must not contain < or > characters` };
  }
  return { value, error: null };
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= LIMITS.email && EMAIL_RE.test(email);
}

function isValidPaymentReference(ref) {
  return typeof ref === 'string' && PAYMENT_REFERENCE_RE.test(ref.trim());
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  LIMITS,
  checkNewPassword,
  cleanText,
  isValidEmail,
  isValidPaymentReference,
};
