const express = require('express');
const router = express.Router();
const {
  getAllInvoices,
  getInvoiceById,
  createInvoice,
  updateInvoice,
  updateInvoiceStatus,
  cancelInvoice,
  deleteInvoice,
  downloadInvoicePdf,
  getInvoicePreview
} = require('../controllers/invoiceController');
const { protect, admin, authorize } = require('../middleware/auth');

router.get('/', protect, authorize('Accountant'), getAllInvoices);
router.get('/:id', protect, authorize('Accountant'), getInvoiceById);
router.get('/:id/preview', protect, authorize('Accountant'), getInvoicePreview);
router.get('/:id/pdf', protect, authorize('Accountant'), downloadInvoicePdf);
router.post('/', protect, authorize('Accountant'), createInvoice);
router.put('/:id', protect, authorize('Accountant'), updateInvoice);
router.patch('/:id/status', protect, authorize('Accountant'), updateInvoiceStatus);
router.post('/:id/cancel', protect, authorize('Accountant'), cancelInvoice);
// Drafts only; issued invoices are cancelled, never deleted.
router.delete('/:id', protect, admin, deleteInvoice);

module.exports = router;
