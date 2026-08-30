const express = require('express');
const router = express.Router();
const { getDashboardStats, getProductionKPIs, searchTelemetry } = require('../controllers/dashboardController');
const { protect, authorize } = require('../middleware/auth');

router.get('/stats',           protect, authorize('Accountant'), getDashboardStats);
router.get('/production-kpis', protect, authorize('Production Employee', 'Accountant'), getProductionKPIs);
router.get('/search',          protect, authorize('Production Employee', 'Accountant'), searchTelemetry);

module.exports = router;
