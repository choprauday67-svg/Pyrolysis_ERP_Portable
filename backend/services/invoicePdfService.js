'use strict';

/**
 * invoicePdfService.js — Professional GST Tax Invoice PDF Generator using PDFMake
 * ─────────────────────────────────────────────────────────────────────────────
 * Generates GST-compliant, modern, industrial-grade Tax Invoices for
 * Indian manufacturing & ERP environments with dynamic payment details.
 */

const path = require('path');
const pdfmake = require('pdfmake');
const Settings = require('../models/settingsModel');
const { parsePlaceOfSupply } = require('../utils/gst');

// Buyer state for the PDF: explicit fields, else the stored place of supply
// ("Uttar Pradesh (09)"), else the company's own state.
const buyerStateLabel = (inv) => {
  if (inv.state || inv.state_code) return `${inv.state || 'Madhya Pradesh'} (${inv.state_code || '23'})`;
  const pos = parsePlaceOfSupply(inv.place_of_supply);
  return pos ? `${pos.state} (${pos.state_code})` : 'Madhya Pradesh (23)';
};

// ─── Embedded Virtual Font Configuration (Serverless & Local Compatible) ─────
const vfsFonts = require('pdfmake/build/vfs_fonts');
for (const [fontFile, base64Data] of Object.entries(vfsFonts)) {
  pdfmake.virtualfs.writeFileSync(fontFile, Buffer.from(base64Data, 'base64'));
}

pdfmake.setFonts({
  Roboto: {
    normal: 'Roboto-Regular.ttf',
    bold: 'Roboto-Medium.ttf',
    italics: 'Roboto-Italic.ttf',
    bolditalics: 'Roboto-MediumItalic.ttf'
  }
});
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy(() => true);

// ─── Numeric & Formatting Helpers ────────────────────────────────────────────
const safeNumber = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (v) => Math.round((safeNumber(v) + Number.EPSILON) * 100) / 100;
const fmtCur = (v) => `₹ ${safeNumber(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ─── Number to Indian Words Helper ───────────────────────────────────────────
const numberToWords = (num) => {
  const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const rounded = safeNumber(num).toFixed(2);
  const n = ('000000000' + rounded).substr(-12).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})\.(\d{2})$/);
  if (!n) return 'Zero Rupees Only';
  let str = '';
  str += (Number(n[1]) !== 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'Crore ' : '';
  str += (Number(n[2]) !== 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'Lakh ' : '';
  str += (Number(n[3]) !== 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'Thousand ' : '';
  str += (Number(n[4]) !== 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'Hundred ' : '';
  str += (Number(n[5]) !== 0) ? ((str !== '') ? 'and ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) + 'Rupees ' : (str ? 'Rupees ' : '');
  str += (Number(n[6]) !== 0) ? ((str !== '') ? 'and ' : '') + (a[Number(n[6])] || b[n[6][0]] + ' ' + a[n[6][1]]) + 'Paise ' : '';
  return (str.trim() ? str.trim() + ' Only' : 'Zero Rupees Only');
};

// ─── Derive Commodity Unit Helper ────────────────────────────────────────────
const deriveUnit = (item) => {
  if (!item) return 'Units';
  // If an explicit unit other than the old fallback 'MT' or 'Units' is provided, respect it
  if (item.unit && item.unit !== 'MT' && item.unit !== 'Units') {
    return item.unit;
  }
  const desc = String(item.product_description || item.commodity || item.product_type || '').toLowerCase();
  if (desc.includes('oil')) return 'Litre';
  if (desc.includes('carbon')) return 'kg';
  if (desc.includes('steel') || desc.includes('wire')) return 'kg';
  if (desc.includes('tyre')) return 'kg';
  if (desc.includes('gas')) return 'kg';
  if (item.unit) return item.unit;
  return 'Units';
};

// ─── Normalize a Single Line-Item ────────────────────────────────────────────
const normalizeItem = (item) => {
  const quantity = safeNumber(item.quantity);
  const rate = safeNumber(item.rate);
  const taxable = round2(safeNumber(item.taxable_amount) || (quantity * rate));
  let cgst = round2(safeNumber(item.cgst));
  let sgst = round2(safeNumber(item.sgst));
  let igst = round2(safeNumber(item.igst));
  const taxPercent = safeNumber(item.tax_percent);

  // Auto-calculate tax when none provided
  if (!cgst && !sgst && !igst) {
    if (taxPercent > 0) {
      cgst = round2((taxPercent / 200) * taxable);
      sgst = round2((taxPercent / 200) * taxable);
    } else {
      cgst = round2(0.09 * taxable);
      sgst = round2(0.09 * taxable);
    }
  }

  if (igst > 0) { cgst = 0; sgst = 0; }

  return {
    product_description: item.product_description || '-',
    hsn_code: item.hsn_code || '3811',
    unit: deriveUnit(item),
    tax_percent: taxPercent || 18,
    quantity,
    rate,
    taxable_amount: taxable,
    cgst,
    sgst,
    igst,
    total_amount: round2(taxable + cgst + sgst + igst)
  };
};

// ─── Compute Invoice-Level Totals ────────────────────────────────────────────
const computeTotals = (items) => {
  const acc = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  for (const it of items) {
    const ni = normalizeItem(it);
    acc.taxable += ni.taxable_amount;
    acc.cgst += ni.cgst;
    acc.sgst += ni.sgst;
    acc.igst += ni.igst;
    acc.total += ni.total_amount;
  }
  return {
    taxable_amount: round2(acc.taxable),
    cgst: round2(acc.cgst),
    sgst: round2(acc.sgst),
    igst: round2(acc.igst),
    total_amount: round2(acc.total)
  };
};

// ─── Main PDF Generation Function ────────────────────────────────────────────
const generateInvoicePdf = async (invoiceData, items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('At least one invoice item is required to generate PDF.');
  }

  // Fetch company & payment settings from backend SQLite database
  let settingsMap = {};
  try {
    const settingsRows = await Settings.getAll();
    if (Array.isArray(settingsRows)) {
      settingsRows.forEach(r => {
        if (r && r.setting_key) {
          settingsMap[r.setting_key] = r.setting_value;
        }
      });
    }
  } catch (_) {
    // Graceful fallback if database settings query is unavailable
  }

  const normalizedItems = items.map(normalizeItem);
  const computedTotals = computeTotals(items);
  const storedTotal = safeNumber(invoiceData.total_amount);

  const totals = storedTotal > 0 ? {
    taxable_amount: round2(safeNumber(invoiceData.taxable_amount)),
    cgst: round2(safeNumber(invoiceData.cgst)),
    sgst: round2(safeNumber(invoiceData.sgst)),
    igst: round2(safeNumber(invoiceData.igst)),
    total_amount: round2(storedTotal)
  } : computedTotals;

  const isInterState = totals.igst > 0;
  const invDateFormatted = invoiceData.invoice_date 
    ? new Date(invoiceData.invoice_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  const dueDateFormatted = invoiceData.due_date
    ? new Date(invoiceData.due_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : '-';

  // Authoritative Company Details from Database / Invoice Data
  const companyName = invoiceData.company_name || settingsMap['COMPANY_NAME'] || 'Harit Mangal Industries';
  const companyAddress = invoiceData.company_address || settingsMap['COMPANY_ADDRESS'] || 'Antri, Gwalior, Madhya Pradesh - 474006, India';
  const companyPhone = invoiceData.company_phone || settingsMap['COMPANY_PHONE'] || '9926308444';
  const companyGst = invoiceData.company_gst || settingsMap['COMPANY_GST'] || '23AAACH7400M1ZZ';

  // ─── Dynamic Payment Details Resolution ────────────────────────────────────
  const paymentMode = String(
    invoiceData.payment_mode ||
    invoiceData.payment_method ||
    invoiceData.mode ||
    settingsMap['DEFAULT_PAYMENT_MODE'] ||
    ''
  ).trim().toLowerCase();

  const bankName = invoiceData.bank_name || settingsMap['BANK_NAME'] || null;
  const accountHolder = invoiceData.account_holder || settingsMap['BANK_ACCOUNT_HOLDER'] || null;
  const accountNo = invoiceData.account_number || settingsMap['BANK_ACCOUNT_NO'] || settingsMap['BANK_ACCOUNT_NUMBER'] || null;
  const ifscCode = invoiceData.ifsc_code || settingsMap['BANK_IFSC'] || settingsMap['BANK_IFSC_CODE'] || null;
  const branch = invoiceData.branch || settingsMap['BANK_BRANCH'] || null;

  const upiId = invoiceData.upi_id || settingsMap['UPI_ID'] || settingsMap['COMPANY_UPI'] || null;
  const upiQrText = invoiceData.upi_qr || settingsMap['UPI_QR_INFO'] || null;

  const paymentRef = String(
    invoiceData.payment_reference ||
    invoiceData.utr ||
    invoiceData.transaction_id ||
    invoiceData.ref ||
    ''
  ).trim();

  const rawPaymentMethod = invoiceData.payment_method || invoiceData.payment_mode || invoiceData.mode || '';
  const displayPaymentMethod = rawPaymentMethod || (paymentMode ? paymentMode.toUpperCase() : 'Bank Transfer / NEFT');

  // Status badge styling
  const statusUpper = (invoiceData.payment_status || 'Pending').toUpperCase();
  const isPaid = statusUpper === 'PAID';
  const statusBg = isPaid ? '#dcfce7' : '#fef3c7';
  const statusColor = isPaid ? '#15803d' : '#b45309';

  // Build Dynamic Payment Section Stack
  let paymentSectionContent = [];

  if (isPaid) {
    const keys = ['Payment Status:', 'Payment Method:'];
    const vals = ['PAID (Settled)', displayPaymentMethod];

    if (paymentRef) {
      keys.push('UTR / Trans. Ref:');
      vals.push(paymentRef);
    }
    if (bankName || accountNo) {
      keys.push('Beneficiary Bank:');
      vals.push(`${bankName || 'Plant Accounts'}${accountNo ? ' (A/c ' + accountNo + ')' : ''}`);
    } else if (upiId) {
      keys.push('UPI Settlement ID:');
      vals.push(upiId);
    }

    paymentSectionContent = [
      { text: 'PAYMENT DETAILS (SETTLED)', fontSize: 7.5, bold: true, color: '#047857', margin: [0, 0, 0, 3] },
      {
        columns: [
          { width: 85, text: keys.join('\n'), fontSize: 7, color: '#64748b', lineHeight: 1.25 },
          { width: '*', text: vals.join('\n'), fontSize: 7, bold: true, color: '#0f172a', lineHeight: 1.25 }
        ]
      }
    ];
  } else if (paymentMode === 'cash') {
    paymentSectionContent = [
      { text: 'PAYMENT METHOD: CASH SETTLEMENT', fontSize: 7.5, bold: true, color: '#0f172a', margin: [0, 0, 0, 3] },
      {
        columns: [
          { width: 85, text: 'Payment Mode:\nStatus:', fontSize: 7, color: '#64748b', lineHeight: 1.25 },
          { width: '*', text: `Cash Payment\nCash on Delivery Scheduled`, fontSize: 7, bold: true, color: '#0f172a', lineHeight: 1.25 }
        ]
      }
    ];
  } else if (paymentMode === 'upi' || (upiId && !bankName && !accountNo)) {
    paymentSectionContent = [
      { text: 'PAYMENT METHOD: UPI / DIGITAL SETTLEMENT', fontSize: 7.5, bold: true, color: '#0f172a', margin: [0, 0, 0, 3] },
      {
        columns: [
          { width: 85, text: 'Payment Mode:\nUPI ID / VPA:' + (upiQrText ? '\nReference / Note:' : '') + '\nStatus:', fontSize: 7, color: '#64748b', lineHeight: 1.25 },
          { width: '*', text: `UPI Instant Transfer\n${upiId || 'Not provided'}` + (upiQrText ? `\n${upiQrText}` : '') + `\n${statusUpper}`, fontSize: 7, bold: true, color: '#0f172a', lineHeight: 1.25 }
        ]
      }
    ];
  } else if (bankName || accountNo || ifscCode || paymentMode.includes('bank') || paymentMode.includes('neft') || paymentMode.includes('rtgs') || paymentMode.includes('cheque')) {
    paymentSectionContent = [
      { text: 'BANK SETTLEMENT DETAILS', fontSize: 7.5, bold: true, color: '#0f172a', margin: [0, 0, 0, 3] },
      {
        columns: [
          { width: 80, text: 'Bank Name:\nAccount Name:\nAccount No:\nIFSC Code:\nBranch:\nStatus:', fontSize: 7, color: '#64748b', lineHeight: 1.25 },
          { width: '*', text: `${bankName || '-'}\n${accountHolder || companyName}\n${accountNo || '-'}\n${ifscCode || '-'}\n${branch || '-'}\n${statusUpper}`, fontSize: 7, bold: true, color: '#0f172a', lineHeight: 1.25 }
        ]
      }
    ];
  } else {
    // Graceful fallback when no payment details exist
    paymentSectionContent = [
      { text: 'PAYMENT DETAILS', fontSize: 7.5, bold: true, color: '#0f172a', margin: [0, 0, 0, 3] },
      {
        text: 'Payment details not configured. Please contact plant accounts.',
        fontSize: 7,
        italics: true,
        color: '#64748b'
      }
    ];
  }

  // ─── Build Line-Items Table ────────────────────────────────────────────────
  const tableBody = [
    // Header Row
    [
      { text: 'S.N.', style: 'tableHeader', alignment: 'center' },
      { text: 'Item Description & Specifications', style: 'tableHeader' },
      { text: 'HSN/SAC', style: 'tableHeader', alignment: 'center' },
      { text: 'Qty', style: 'tableHeader', alignment: 'right' },
      { text: 'Unit', style: 'tableHeader', alignment: 'center' },
      { text: 'Rate (₹)', style: 'tableHeader', alignment: 'right' },
      { text: 'Taxable Val (₹)', style: 'tableHeader', alignment: 'right' },
      isInterState 
        ? { text: 'IGST (₹)', style: 'tableHeader', alignment: 'right' }
        : { text: 'CGST (₹)', style: 'tableHeader', alignment: 'right' },
      isInterState
        ? { text: 'Total (₹)', style: 'tableHeader', alignment: 'right' }
        : { text: 'SGST (₹)', style: 'tableHeader', alignment: 'right' },
      ...(isInterState ? [] : [{ text: 'Total (₹)', style: 'tableHeader', alignment: 'right' }])
    ]
  ];

  normalizedItems.forEach((item, index) => {
    const isEven = index % 2 === 1;
    const rowBg = isEven ? '#f8fafc' : '#ffffff';

    const row = [
      { text: String(index + 1), alignment: 'center', fillColor: rowBg, fontSize: 8 },
      { text: item.product_description, fillColor: rowBg, fontSize: 8 },
      { text: item.hsn_code || '-', alignment: 'center', fillColor: rowBg, fontSize: 8 },
      { text: Number(item.quantity).toLocaleString('en-IN'), alignment: 'right', fillColor: rowBg, fontSize: 8 },
      { text: item.unit || 'Units', alignment: 'center', fillColor: rowBg, fontSize: 8 },
      { text: safeNumber(item.rate).toFixed(2), alignment: 'right', fillColor: rowBg, fontSize: 8 },
      { text: safeNumber(item.taxable_amount).toFixed(2), alignment: 'right', fillColor: rowBg, fontSize: 8 },
      isInterState
        ? { text: safeNumber(item.igst).toFixed(2), alignment: 'right', fillColor: rowBg, fontSize: 8 }
        : { text: safeNumber(item.cgst).toFixed(2), alignment: 'right', fillColor: rowBg, fontSize: 8 },
      isInterState
        ? { text: safeNumber(item.total_amount).toFixed(2), bold: true, alignment: 'right', fillColor: rowBg, fontSize: 8, color: '#0f172a' }
        : { text: safeNumber(item.sgst).toFixed(2), alignment: 'right', fillColor: rowBg, fontSize: 8 },
      ...(isInterState ? [] : [{ text: safeNumber(item.total_amount).toFixed(2), bold: true, alignment: 'right', fillColor: rowBg, fontSize: 8, color: '#0f172a' }])
    ];
    tableBody.push(row);
  });

  const colWidths = isInterState
    ? [22, '*', 45, 35, 30, 52, 62, 52, 70]
    : [20, '*', 42, 32, 28, 46, 56, 46, 46, 62];

  // ─── PDF Document Definition ───────────────────────────────────────────────
  const docDefinition = {
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [32, 30, 32, 30],
    defaultStyle: {
      font: 'Roboto',
      fontSize: 8.5,
      color: '#1e293b',
      lineHeight: 1.15
    },
    styles: {
      companyName: {
        fontSize: 15,
        bold: true,
        color: '#0f172a',
        letterSpacing: 0.5
      },
      invoiceBadge: {
        fontSize: 13,
        bold: true,
        color: '#065f46',
        letterSpacing: 1
      },
      cardTitle: {
        fontSize: 8,
        bold: true,
        color: '#065f46',
        letterSpacing: 0.5
      },
      tableHeader: {
        fontSize: 7.5,
        bold: true,
        color: '#ffffff',
        fillColor: '#0f172a'
      },
      summaryLabel: {
        fontSize: 8,
        color: '#475569'
      },
      summaryVal: {
        fontSize: 8,
        bold: true,
        color: '#0f172a'
      },
      grandTotalLabel: {
        fontSize: 9.5,
        bold: true,
        color: '#065f46'
      },
      grandTotalVal: {
        fontSize: 10.5,
        bold: true,
        color: '#065f46'
      }
    },
    content: [
      // ── Header Section ────────────────────────────────────────────────────
      {
        columns: [
          // Left: Company Info
          {
            width: '*',
            stack: [
              { text: companyName, style: 'companyName' },
              { text: 'Green Energy & Pyrolysis Resource Recycling Plant', fontSize: 7.5, color: '#059669', bold: true, margin: [0, 1, 0, 3] },
              { text: companyAddress, fontSize: 7.5, color: '#334155' },
              {
                margin: [0, 2, 0, 0],
                text: [
                  { text: 'GSTIN: ', bold: true, color: '#0f172a', fontSize: 7.5 },
                  { text: companyGst, bold: true, color: '#065f46', fontSize: 7.5 },
                  { text: '  |  Phone: ', bold: true, color: '#0f172a', fontSize: 7.5 },
                  { text: companyPhone, fontSize: 7.5, color: '#334155' }
                ]
              }
            ]
          },
          // Right: Invoice Title & Metadata
          {
            width: 175,
            stack: [
              {
                table: {
                  widths: ['*'],
                  body: [
                    [
                      {
                        fillColor: '#ecfdf5',
                        border: [true, true, true, true],
                        borderColor: ['#a7f3d0', '#a7f3d0', '#a7f3d0', '#a7f3d0'],
                        stack: [
                          { text: 'TAX INVOICE', style: 'invoiceBadge', alignment: 'center' },
                          { text: 'ORIGINAL FOR RECIPIENT', fontSize: 6.5, color: '#047857', bold: true, alignment: 'center', margin: [0, 1, 0, 0] }
                        ],
                        margin: [3, 3, 3, 3]
                      }
                    ]
                  ]
                },
                layout: {
                  hLineWidth: () => 1,
                  vLineWidth: () => 1,
                  hLineColor: () => '#a7f3d0',
                  vLineColor: () => '#a7f3d0'
                }
              },
              {
                margin: [0, 4, 0, 0],
                table: {
                  widths: [65, '*'],
                  body: [
                    [{ text: 'Invoice No:', bold: true, fontSize: 7.5, color: '#475569' }, { text: invoiceData.invoice_number || 'INV-DRAFT', fontSize: 7.5, bold: true, color: '#0f172a' }],
                    [{ text: 'Invoice Date:', bold: true, fontSize: 7.5, color: '#475569' }, { text: invDateFormatted, fontSize: 7.5, color: '#0f172a' }],
                    [{ text: 'Due Date:', bold: true, fontSize: 7.5, color: '#475569' }, { text: dueDateFormatted, fontSize: 7.5, color: '#0f172a' }],
                    [
                      { text: 'Status:', bold: true, fontSize: 7.5, color: '#475569' },
                      {
                        text: ` ${statusUpper} `,
                        fontSize: 7,
                        bold: true,
                        color: statusColor,
                        fillColor: statusBg,
                        alignment: 'center'
                      }
                    ]
                  ]
                },
                layout: 'noBorders'
              }
            ]
          }
        ],
        margin: [0, 0, 0, 8]
      },

      // ── Decorative Accent Bar ─────────────────────────────────────────────
      {
        table: {
          widths: ['*'],
          body: [[{ text: '', fillColor: '#059669', height: 2 }]]
        },
        layout: 'noBorders',
        margin: [0, 0, 0, 8]
      },

      // ── Buyer Details & Dispatch Information Cards ─────────────────────────
      {
        columns: [
          // Billed To Card
          {
            width: '*',
            table: {
              widths: ['*'],
              body: [
                [
                  {
                    fillColor: '#f8fafc',
                    border: [true, true, true, true],
                    borderColor: ['#cbd5e1', '#cbd5e1', '#cbd5e1', '#cbd5e1'],
                    stack: [
                      { text: 'BILLED TO (BUYER DETAILS)', style: 'cardTitle', margin: [0, 0, 0, 3] },
                      { text: invoiceData.customer_name || 'Cash Sale / Unregistered Buyer', bold: true, fontSize: 8.5, color: '#0f172a' },
                      { text: invoiceData.address || '-', fontSize: 7.5, color: '#334155', margin: [0, 1, 0, 1] },
                      {
                        margin: [0, 1, 0, 0],
                        text: [
                          { text: 'GSTIN: ', bold: true, fontSize: 7.5, color: '#0f172a' },
                          { text: invoiceData.gst_number || 'URP (Unregistered)', fontSize: 7.5, color: '#065f46', bold: true }
                        ]
                      },
                      {
                        margin: [0, 1, 0, 0],
                        text: [
                          { text: 'State: ', color: '#64748b', fontSize: 7 },
                          { text: buyerStateLabel(invoiceData), fontSize: 7, color: '#334155' },
                          { text: '   Phone: ', color: '#64748b', fontSize: 7 },
                          { text: invoiceData.phone || '-', fontSize: 7, color: '#334155' }
                        ]
                      }
                    ],
                    margin: [6, 5, 6, 5]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: () => 0.75,
              vLineWidth: () => 0.75,
              hLineColor: () => '#cbd5e1',
              vLineColor: () => '#cbd5e1'
            }
          },
          // Transport / Dispatch Card
          {
            width: 195,
            table: {
              widths: ['*'],
              body: [
                [
                  {
                    fillColor: '#f8fafc',
                    border: [true, true, true, true],
                    borderColor: ['#cbd5e1', '#cbd5e1', '#cbd5e1', '#cbd5e1'],
                    stack: [
                      { text: 'DISPATCH & TRANSPORT DETAILS', style: 'cardTitle', margin: [0, 0, 0, 3] },
                      {
                        table: {
                          widths: [65, '*'],
                          body: [
                            [{ text: 'E-Way Bill No:', color: '#64748b', fontSize: 7 }, { text: invoiceData.eway_bill_number || '-', fontSize: 7, bold: true, color: '#0f172a' }],
                            [{ text: 'Vehicle No:', color: '#64748b', fontSize: 7 }, { text: invoiceData.vehicle_number || '-', fontSize: 7, color: '#0f172a' }],
                            [{ text: 'Transporter:', color: '#64748b', fontSize: 7 }, { text: invoiceData.transport_name || '-', fontSize: 7, color: '#0f172a' }],
                            [{ text: 'Place of Supply:', color: '#64748b', fontSize: 7 }, { text: invoiceData.place_of_supply || (invoiceData.state || 'Madhya Pradesh'), fontSize: 7, color: '#0f172a' }],
                            [{ text: 'Challan No/Date:', color: '#64748b', fontSize: 7 }, { text: `${invoiceData.challan_number || '-'}${invoiceData.challan_date ? ' / ' + invoiceData.challan_date : ''}`, fontSize: 7, color: '#0f172a' }]
                          ]
                        },
                        layout: 'noBorders'
                      }
                    ],
                    margin: [6, 5, 6, 5]
                  }
                ]
              ]
            },
            layout: {
              hLineWidth: () => 0.75,
              vLineWidth: () => 0.75,
              hLineColor: () => '#cbd5e1',
              vLineColor: () => '#cbd5e1'
            },
            margin: [8, 0, 0, 0]
          }
        ],
        margin: [0, 0, 0, 8]
      },

      // ── Line-Items Table ──────────────────────────────────────────────────
      {
        table: {
          headerRows: 1,
          widths: colWidths,
          body: tableBody
        },
        layout: {
          hLineWidth: (i, node) => (i === 0 || i === 1 || i === node.table.body.length) ? 1 : 0.5,
          vLineWidth: () => 0.5,
          hLineColor: (i, node) => i === 1 ? '#0f172a' : (i === 0 || i === node.table.body.length ? '#cbd5e1' : '#e2e8f0'),
          vLineColor: () => '#e2e8f0',
          paddingLeft: () => 4,
          paddingRight: () => 4,
          paddingTop: () => 3.5,
          paddingBottom: () => 3.5
        },
        margin: [0, 0, 0, 8]
      },

      // ── Bottom Section: Amount in Words, Payment Details, and Totals ──────
      {
        columns: [
          // Left Column (Words & Dynamic Payment Details)
          {
            width: '*',
            stack: [
              // Amount in Words Box
              {
                table: {
                  widths: ['*'],
                  body: [
                    [
                      {
                        fillColor: '#f0fdf4',
                        border: [true, true, true, true],
                        borderColor: ['#bbf7d0', '#bbf7d0', '#bbf7d0', '#bbf7d0'],
                        stack: [
                          { text: 'INVOICE AMOUNT IN WORDS:', fontSize: 7, bold: true, color: '#047857' },
                          { text: numberToWords(totals.total_amount), bold: true, fontSize: 7.5, color: '#065f46', margin: [0, 1, 0, 0] }
                        ],
                        margin: [5, 4, 5, 4]
                      }
                    ]
                  ]
                },
                layout: {
                  hLineWidth: () => 0.75,
                  vLineWidth: () => 0.75,
                  hLineColor: () => '#bbf7d0',
                  vLineColor: () => '#bbf7d0'
                },
                margin: [0, 0, 0, 6]
              },
              // Payment Details Box (Dynamic: UPI, Cash, Bank, or Graceful fallback)
              {
                table: {
                  widths: ['*'],
                  body: [
                    [
                      {
                        fillColor: '#f8fafc',
                        border: [true, true, true, true],
                        borderColor: ['#cbd5e1', '#cbd5e1', '#cbd5e1', '#cbd5e1'],
                        stack: paymentSectionContent,
                        margin: [5, 4, 5, 4]
                      }
                    ]
                  ]
                },
                layout: {
                  hLineWidth: () => 0.75,
                  vLineWidth: () => 0.75,
                  hLineColor: () => '#cbd5e1',
                  vLineColor: () => '#cbd5e1'
                }
              }
            ]
          },
          // Right Column (Totals Breakdown)
          {
            width: 200,
            table: {
              widths: [105, '*'],
              body: [
                [{ text: 'Total Taxable Amount:', style: 'summaryLabel' }, { text: fmtCur(totals.taxable_amount), style: 'summaryVal', alignment: 'right' }],
                ...(isInterState ? [
                  [{ text: 'Integrated Tax (IGST 18%):', style: 'summaryLabel' }, { text: fmtCur(totals.igst), style: 'summaryVal', alignment: 'right' }]
                ] : [
                  [{ text: 'Central Tax (CGST 9%):', style: 'summaryLabel' }, { text: fmtCur(totals.cgst), style: 'summaryVal', alignment: 'right' }],
                  [{ text: 'State Tax (SGST 9%):', style: 'summaryLabel' }, { text: fmtCur(totals.sgst), style: 'summaryVal', alignment: 'right' }]
                ]),
                [
                  { text: 'Total GST Amount:', style: 'summaryLabel' },
                  { text: fmtCur(isInterState ? totals.igst : (totals.cgst + totals.sgst)), style: 'summaryVal', alignment: 'right' }
                ],
                [
                  { text: 'TOTAL INVOICE VALUE:', style: 'grandTotalLabel', fillColor: '#ecfdf5' },
                  { text: fmtCur(totals.total_amount), style: 'grandTotalVal', alignment: 'right', fillColor: '#ecfdf5' }
                ]
              ]
            },
            layout: {
              hLineWidth: (i, node) => (i === 0 || i === node.table.body.length - 1 || i === node.table.body.length) ? 1 : 0.5,
              vLineWidth: () => 0.5,
              hLineColor: (i, node) => i === node.table.body.length ? '#059669' : '#cbd5e1',
              vLineColor: () => '#e2e8f0',
              paddingLeft: () => 6,
              paddingRight: () => 6,
              paddingTop: () => 3.5,
              paddingBottom: () => 3.5
            },
            margin: [8, 0, 0, 0]
          }
        ],
        margin: [0, 0, 0, 10]
      },

      // ── Terms & Conditions and Authorized Signatory ────────────────────────
      {
        columns: [
          // Terms & Conditions
          {
            width: '*',
            stack: [
              { text: 'TERMS & CONDITIONS:', fontSize: 7, bold: true, color: '#475569' },
              {
                text: '1. Goods once sold will not be accepted back or exchanged.\n2. Interest @ 18% p.a. will be levied on payments delayed beyond the due date.\n3. All disputes are subject to Gwalior (M.P.) jurisdiction only.',
                fontSize: 6.5,
                color: '#64748b',
                lineHeight: 1.25,
                margin: [0, 1, 0, 0]
              }
            ]
          },
          // Authorized Signatory
          {
            width: 175,
            stack: [
              { text: `For ${companyName}`, fontSize: 7.5, bold: true, alignment: 'right', color: '#0f172a' },
              { text: '', margin: [0, 12, 0, 12] }, // Signatory signature space
              { text: 'Authorised Signatory', fontSize: 7, bold: true, color: '#475569', alignment: 'right' }
            ]
          }
        ]
      }
    ]
  };

  const pdfDoc = pdfmake.createPdf(docDefinition);
  const buffer = await pdfDoc.getBuffer();
  return buffer;
};

// Aliases for compatibility
const buildInvoicePdf = generateInvoicePdf;

module.exports = {
  generateInvoicePdf,
  buildInvoicePdf
};
