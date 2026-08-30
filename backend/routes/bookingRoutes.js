const express = require('express');
const router = express.Router();
const bookingController = require('../controllers/bookingController');
const { protect, authorize } = require('../middleware/auth');

// Buyers (and Admin) can create bookings and view their own bookings
router.post('/', protect, authorize('Buyer'), bookingController.createBooking);
router.get('/my', protect, authorize('Buyer'), bookingController.getCustomerBookings);

// Accountants and Admins can view all bookings and update statuses
router.get('/all', protect, authorize('Accountant'), bookingController.getAllBookings);
router.patch('/:id/status', protect, authorize('Accountant'), bookingController.updateBookingStatus);


module.exports = router;

