'use strict';

const express = require('express');
const router = express.Router();
const bookingController = require('../controllers/bookingController');
const { protect } = require('../middleware/auth');

// Phase 5 step 6: every other /api/bookings route is served by FastAPI
// (backend_py/app/routers/bookings.py). The invoice PDF (pdfmake) stays here
// until the reports step; fastapiProxy.js (EXPRESS_ONLY) and vercel.json route
// it here.
router.get('/:id/invoice', protect, bookingController.downloadBookingInvoice);

module.exports = router;
