const express = require('express');
const router = express.Router();

const {
  getSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier
} = require('../controllers/supplierController');
const { protect, admin, authorize } = require('../middleware/auth');

router.get('/', protect, authorize('Accountant'), getSuppliers);
router.post('/', protect, authorize('Accountant'), createSupplier);
router.put('/:id', protect, admin, updateSupplier);
router.delete('/:id', protect, admin, deleteSupplier);


module.exports = router;
