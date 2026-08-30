const express = require('express');
const router = express.Router();
const { getAllCustomers, getCustomerById, createCustomer, updateCustomer, deleteCustomer } = require('../controllers/customerController');
const { protect, admin, authorize } = require('../middleware/auth');

router.get('/', protect, authorize('Accountant'), getAllCustomers);
router.get('/:id', protect, authorize('Accountant'), getCustomerById);
router.post('/', protect, authorize('Accountant'), createCustomer);
router.put('/:id', protect, authorize('Accountant'), updateCustomer);
router.delete('/:id', protect, admin, deleteCustomer);


module.exports = router;

