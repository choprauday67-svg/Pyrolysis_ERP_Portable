const express = require('express');
const router = express.Router();
const { exportGstSalesPdf } = require('../controllers/reportController');
const { protect, authorize } = require('../middleware/auth');

// Phase 5, step 7: the other report routes are served by FastAPI
// (backend_py/app/routers/reports.py); only the PDF export stays here.
router.get('/gst-sales/export/pdf', protect, authorize('Accountant'), exportGstSalesPdf);

module.exports = router;
