const express = require('express');
const router = express.Router();
const { getInventories, getInventory, createInventory, updateInventory, deleteInventory, getInventorySummary } = require('../controllers/inventoryController');
const { protect, admin, authorize } = require('../middleware/auth');

router.route('/')
    .get(protect, authorize('Production Employee', 'Accountant'), getInventories)
    .post(protect, authorize('Production Employee'), createInventory);

router.get('/summary', protect, authorize('Production Employee', 'Accountant'), getInventorySummary);

router.route('/:id')
    .get(protect, authorize('Production Employee', 'Accountant'), getInventory)
    .put(protect, authorize('Production Employee'), updateInventory)
    .delete(protect, admin, deleteInventory);


module.exports = router;

