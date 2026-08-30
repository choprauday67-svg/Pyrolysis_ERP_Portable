'use strict';

const { generateInvoicePdf } = require('../services/invoicePdfService');

async function runPdfTests() {
  console.log('🧪 Testing Dynamic Industrial GST Invoice Generator...\n');

  // Base invoice data
  const baseInvoice = {
    invoice_number: 'INV-2026-0001',
    invoice_date: '2026-08-29',
    due_date: '2026-09-15',
    customer_name: 'Apex Fuel Industries Ltd.',
    address: 'Plot 45, Industrial Growth Centre, Malanpur, Bhind, MP - 477117',
    gst_number: '23AAACA1234F1Z5',
    state: 'Madhya Pradesh',
    state_code: '23',
    eway_bill_number: 'EWB23984729104',
    vehicle_number: 'MP-07-GA-5421',
    transport_name: 'National Logistics Express',
    place_of_supply: 'Madhya Pradesh (23)',
    payment_status: 'Paid',
    taxable_amount: 100000,
    cgst: 9000,
    sgst: 9000,
    igst: 0,
    total_amount: 118000
  };

  const sampleItems = [
    {
      product_description: 'Industrial Pyrolysis Fuel Oil (Grade A - Flash point > 45°C, Gross Calorific Value: 10,200 kcal/kg)',
      hsn_code: '2710',
      quantity: 2000,
      unit: 'Litres',
      rate: 50,
      taxable_amount: 100000,
      cgst: 9000,
      sgst: 9000,
      igst: 0,
      total_amount: 118000
    }
  ];

  // 1. Test Invoice with Bank Payment Details
  const invBank = {
    ...baseInvoice,
    invoice_number: 'INV-2026-BANK',
    payment_mode: 'Bank',
    bank_name: 'State Bank of India',
    account_holder: 'Harit Mangal Industries',
    account_number: '394857201948',
    ifsc_code: 'SBIN0001234',
    branch: 'Gwalior Main Branch'
  };
  const bufBank = await generateInvoicePdf(invBank, sampleItems);
  const isValidBank = bufBank.subarray(0, 4).toString('utf-8') === '%PDF';
  console.log(`✅ [1/5] Bank Payment Mode Invoice: ${bufBank.length} bytes, Valid: ${isValidBank}`);

  // 2. Test Invoice with UPI Payment Details
  const invUpi = {
    ...baseInvoice,
    invoice_number: 'INV-2026-UPI',
    payment_mode: 'UPI',
    upi_id: 'haritmangal@upi',
    upi_qr: 'Scan via GPay / PhonePe / Paytm / BHIM'
  };
  const bufUpi = await generateInvoicePdf(invUpi, sampleItems);
  const isValidUpi = bufUpi.subarray(0, 4).toString('utf-8') === '%PDF';
  console.log(`✅ [2/5] UPI Payment Mode Invoice: ${bufUpi.length} bytes, Valid: ${isValidUpi}`);

  // 3. Test Invoice with Cash Payment Method
  const invCash = {
    ...baseInvoice,
    invoice_number: 'INV-2026-CASH',
    payment_mode: 'Cash',
    payment_status: 'Paid'
  };
  const bufCash = await generateInvoicePdf(invCash, sampleItems);
  const isValidCash = bufCash.subarray(0, 4).toString('utf-8') === '%PDF';
  console.log(`✅ [3/5] Cash Payment Mode Invoice: ${bufCash.length} bytes, Valid: ${isValidCash}`);

  // 4. Test Invoice with No Payment Details Configured
  const invNoPayment = {
    ...baseInvoice,
    invoice_number: 'INV-2026-NOPAY',
    payment_mode: null,
    bank_name: null,
    account_number: null,
    ifsc_code: null,
    upi_id: null
  };
  const bufNoPay = await generateInvoicePdf(invNoPayment, sampleItems);
  const isValidNoPay = bufNoPay.subarray(0, 4).toString('utf-8') === '%PDF';
  console.log(`✅ [4/5] No Payment Details (Graceful Fallback): ${bufNoPay.length} bytes, Valid: ${isValidNoPay}`);

  // 5. Test Inter-State (IGST) Multi-item Invoice with Long Technical Descriptions
  const invInterMulti = {
    invoice_number: 'INV-2026-INTER',
    invoice_date: '2026-08-29',
    due_date: '2026-09-10',
    customer_name: 'Gujarat Petrochem Corporation',
    address: 'Sector 12, GIDC Industrial Estate, Ankleshwar, Gujarat - 393002',
    gst_number: '24AABCG5544H1Z2',
    state: 'Gujarat',
    state_code: '24',
    payment_status: 'Pending',
    payment_mode: 'Bank',
    bank_name: 'State Bank of India',
    account_holder: 'Harit Mangal Industries',
    account_number: '394857201948',
    ifsc_code: 'SBIN0001234',
    branch: 'Gwalior Main Branch',
    taxable_amount: 283500,
    cgst: 0,
    sgst: 0,
    igst: 51030,
    total_amount: 334530
  };

  const multiItems = [
    {
      product_description: 'Pyrolysis Fuel Oil (Grade 1 Super Refined) conforming to IS 1460 specifications. Suitable for boiler, furnace, and industrial hot mix plants. Low ash content (<0.02%), Moisture content <0.5%, High calorific yield.',
      hsn_code: '27101990',
      quantity: 5000,
      unit: 'Litres',
      rate: 46.50,
      taxable_amount: 232500,
      cgst: 0,
      sgst: 0,
      igst: 41850,
      total_amount: 274350
    },
    {
      product_description: 'Super-fine carbon black reinforcement powder passed through 325 mesh sieve. Moisture content strictly maintained under 1.0%, iodine absorption value 82 mg/g, DBP absorption 102 cm3/100g.',
      hsn_code: '28030010',
      quantity: 1500,
      unit: 'kg',
      rate: 34.00,
      taxable_amount: 51000,
      cgst: 0,
      sgst: 0,
      igst: 9180,
      total_amount: 60180
    }
  ];

  const bufInter = await generateInvoicePdf(invInterMulti, multiItems);
  const isValidInter = bufInter.subarray(0, 4).toString('utf-8') === '%PDF';
  console.log(`✅ [5/5] Multi-item Inter-state (IGST) Invoice: ${bufInter.length} bytes, Valid: ${isValidInter}`);

  const allPassed = isValidBank && isValidUpi && isValidCash && isValidNoPay && isValidInter;

  if (allPassed) {
    console.log('\n🎉 All Dynamic Industrial GST Invoice Tests Passed Successfully!');
    process.exit(0);
  } else {
    console.error('\n❌ Some PDF Generator Tests Failed!');
    process.exit(1);
  }
}

runPdfTests().catch(err => {
  console.error('PDF Test Error:', err);
  process.exit(1);
});
