const express = require('express');
const router = express.Router();
const { downloadInvoicePdf } = require('../controllers/invoiceController');
const { protect, authorize } = require('../middleware/auth');

// Phase 5 step 5: every other /api/invoices route is served by FastAPI
// (backend_py/app/routers/invoices.py). The PDF (pdfmake) stays here until the
// reports step; fastapiProxy.js (EXPRESS_ONLY) and vercel.json route it here.
router.get('/:id/pdf', protect, authorize('Accountant'), downloadInvoicePdf);

module.exports = router;
