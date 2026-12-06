'use strict';

// Money helpers (Phase 2 review). Amounts are rounded and taxed in whole paise
// (integers), so binary floating point cannot push a value to the wrong side of
// a half: the old Math.round((v + EPSILON) * 100) / 100 turned 9% of ₹105.50
// (9.495) into 9.49 instead of 9.50, and mis-rounded about a third of all
// half-paisa values above ₹2.
// Rounding is half away from zero, to the nearest paisa.

// Strips binary noise (e.g. 213.49999999999997 → 213.5) before rounding.
// 15 significant digits is exact for every amount this app can store
// (NUMERIC(12,2) holds at most ~10^10 rupees = 10^12 paise).
function clean(n) {
  return Number(n.toPrecision(15));
}

function roundHalfAway(n) {
  const c = clean(n);
  return Math.sign(c) * Math.round(Math.abs(c));
}

/** Any amount (number or numeric string) → integer paise. Invalid → 0. */
function toPaise(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return roundHalfAway(n * 100) || 0;
}

function fromPaise(paise) {
  return paise / 100;
}

/** Rounds an amount to 2 decimals (half away from zero). */
function round2(value) {
  return fromPaise(toPaise(value));
}

/** ratePercent % of an amount given in paise, rounded to whole paise. */
function percentOfPaise(paise, ratePercent) {
  return roundHalfAway((paise * Number(ratePercent)) / 100) || 0;
}

/**
 * GST on a taxable amount. Intra-state: CGST and SGST are each half the rate,
 * each rounded to the paisa, so they are always equal and the tax is their sum.
 * Inter-state: one IGST amount at the full rate.
 */
function gstBreakdown(taxable, ratePercent = 18, { interstate = false } = {}) {
  const taxablePaise = toPaise(taxable);
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  if (interstate) {
    igst = percentOfPaise(taxablePaise, ratePercent);
  } else {
    cgst = percentOfPaise(taxablePaise, Number(ratePercent) / 2);
    sgst = cgst;
  }
  const tax = cgst + sgst + igst;
  return {
    taxable: fromPaise(taxablePaise),
    cgst: fromPaise(cgst),
    sgst: fromPaise(sgst),
    igst: fromPaise(igst),
    tax: fromPaise(tax),
    total: fromPaise(taxablePaise + tax),
  };
}

/** Exact sum of amounts (each rounded to the paisa first). */
function sumMoney(values) {
  return fromPaise(values.reduce((acc, v) => acc + toPaise(v), 0));
}

module.exports = {
  toPaise,
  fromPaise,
  round2,
  percentOfPaise,
  gstBreakdown,
  sumMoney,
};
