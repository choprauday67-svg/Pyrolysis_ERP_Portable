const express = require('express');
const router = express.Router();
const {
  getDailyProductionReport,
  getMonthlyProfitReport,
  getProductRevenueReport,
  getExpenseReport,
  getGstSalesReport,
  exportDailyProductionCsv,
  exportMonthlyProfitExcel,
  exportGstSalesPdf
} = require('../controllers/reportController');
const { protect, authorize } = require('../middleware/auth');

router.get('/daily-production', protect, authorize('Production Employee', 'Accountant'), getDailyProductionReport);
router.get('/daily-production/export/csv', protect, authorize('Production Employee', 'Accountant'), exportDailyProductionCsv);

router.get('/monthly-profit', protect, authorize('Accountant'), getMonthlyProfitReport);
router.get('/product-revenue', protect, authorize('Accountant'), getProductRevenueReport);
router.get('/expenses', protect, authorize('Accountant'), getExpenseReport);
router.get('/gst-sales', protect, authorize('Accountant'), getGstSalesReport);

router.get('/monthly-profit/export/excel', protect, authorize('Accountant'), exportMonthlyProfitExcel);
router.get('/gst-sales/export/pdf', protect, authorize('Accountant'), exportGstSalesPdf);

module.exports = router;


