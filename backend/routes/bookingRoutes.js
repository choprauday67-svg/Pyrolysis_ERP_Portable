'use strict';

const express = require('express');
const router = express.Router();
const bookingController = require('../controllers/bookingController');
const { protect, authorize } = require('../middleware/auth');

// ── Static Collection Routes (MUST precede parameterized /:id routes) ────────
router.post('/', protect, authorize('Buyer'), bookingController.createBooking);
router.get('/all', protect, authorize('Accountant'), bookingController.getAllBookings);
router.get('/my', protect, authorize('Buyer'), bookingController.getCustomerBookings);

// ── Parameterized Action Routes ──────────────────────────────────────────────
router.post('/:id/payment', protect, authorize('Buyer'), bookingController.submitPayment);
router.post('/:id/verify-payment', protect, authorize('Accountant'), bookingController.verifyPayment);
router.post('/:id/reject-payment', protect, authorize('Accountant'), bookingController.rejectPayment);
router.get('/:id/events', protect, authorize('Accountant'), bookingController.getBookingEvents);
router.post('/:id/accept', protect, authorize('Accountant'), bookingController.acceptBooking);
router.post('/:id/reject', protect, authorize('Accountant'), bookingController.rejectBooking);
router.patch('/:id/status', protect, authorize('Accountant'), bookingController.updateBookingStatus);
router.get('/:id/invoice', protect, bookingController.downloadBookingInvoice);
router.get('/:id', protect, bookingController.getBookingById);

module.exports = router;


