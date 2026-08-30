const express = require('express');
const router = express.Router();
const { getSales, getSale, createSale, updateSale, deleteSale } = require('../controllers/salesController');
const { protect, admin, authorize } = require('../middleware/auth');

router.route('/')
    .get(protect, authorize('Production Employee', 'Accountant'), getSales)
    .post(protect, authorize('Production Employee', 'Accountant'), createSale);

router.route('/:id')
    .get(protect, authorize('Production Employee', 'Accountant'), getSale)
    .put(protect, authorize('Production Employee', 'Accountant'), updateSale)
    .delete(protect, admin, deleteSale);

module.exports = router;


