const express = require('express');
const router = express.Router();
const { getSettings, saveLimits, savePrices, bulkSave } = require('../controllers/settingsController');
const { protect, admin, authorize } = require('../middleware/auth');

router.get('/', protect, authorize('Accountant'), getSettings);
router.post('/limits', protect, admin, saveLimits);
router.post('/prices', protect, admin, savePrices);
router.post('/bulk', protect, admin, bulkSave);


module.exports = router;

