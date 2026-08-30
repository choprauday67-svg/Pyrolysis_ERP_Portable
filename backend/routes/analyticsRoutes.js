const express = require('express');
const router = express.Router();
const { getProfitAnalytics } = require('../controllers/analyticsController');
const { protect, authorize } = require('../middleware/auth');

router.get('/profit', protect, authorize('Accountant'), getProfitAnalytics);

module.exports = router;


