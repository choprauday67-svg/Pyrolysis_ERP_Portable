'use strict';

// GST helpers (Phase 3 / H5): state codes, GSTIN format, place of supply.

// GST state / union territory codes.
const STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

// 2-digit state code, 10-character PAN, entity number, 'Z', check character.
const GSTIN_RE = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const DEFAULT_COMPANY_STATE_CODE = '23'; // Madhya Pradesh (company GSTIN 23…)

function normalizeGstin(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function isValidGstin(value) {
  const g = normalizeGstin(value);
  const m = GSTIN_RE.exec(g);
  return Boolean(m && STATES[m[1]]);
}

function stateName(code) {
  return STATES[code] || null;
}

// Accepts a code ('09' or 9) or a state name; returns the 2-digit code or null.
function resolveStateCode(value) {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).trim();
  if (/^\d{1,2}$/.test(s)) {
    const code = s.padStart(2, '0');
    return STATES[code] ? code : null;
  }
  const lower = s.toLowerCase();
  const hit = Object.entries(STATES).find(([, name]) => name.toLowerCase() === lower);
  return hit ? hit[0] : null;
}

function companyStateCode(settingsMap = {}) {
  const gst = normalizeGstin(settingsMap.COMPANY_GST);
  return /^\d{2}/.test(gst) && STATES[gst.slice(0, 2)] ? gst.slice(0, 2) : DEFAULT_COMPANY_STATE_CODE;
}

// "Madhya Pradesh (23)" — the format the invoice PDF shows and parses.
function placeOfSupply(code) {
  return STATES[code] ? `${STATES[code]} (${code})` : null;
}

function parsePlaceOfSupply(text) {
  const m = /^(.*)\s\((\d{2})\)$/.exec(String(text || ''));
  return m ? { state: m[1], state_code: m[2] } : null;
}

module.exports = {
  STATES,
  isValidGstin,
  normalizeGstin,
  stateName,
  resolveStateCode,
  companyStateCode,
  placeOfSupply,
  parsePlaceOfSupply,
};
