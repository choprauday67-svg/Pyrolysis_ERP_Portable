const Booking = require('../models/bookingModel');
const Rates = require('../models/ratesModel');

exports.createBooking = async (req, res) => {
    try {
        const { product_type, quantity } = req.body;
        const numQty = parseFloat(quantity);
        if (!numQty || numQty <= 0) {
            return res.status(400).json({ message: "Invalid quantity for booking" });
        }

        const rate = await Rates.getRate(product_type);
        if (!rate) {
            return res.status(400).json({ message: "Invalid product type for booking" });
        }

        const totalPrice = parseFloat(rate) * numQty;
        const bookingId = await Booking.create({
            user_id: req.user.id,
            product_type,
            quantity: numQty,
            total_price: totalPrice,
            status: 'Pending'
        });

        res.status(201).json({ 
            success: true,
            message: "Booking submitted for processing", 
            bookingId,
            totalPrice 
        });
    } catch (err) {
        console.error("Booking error:", err);
        res.status(500).json({ success: false, message: "System error during booking execution" });
    }
};


exports.getCustomerBookings = async (req, res) => {
    try {
        const bookings = await Booking.getByUser(req.user.id);
        res.json({ data: bookings });
    } catch (err) {
        res.status(500).json({ message: "Internal Error" });
    }
};

exports.getAllBookings = async (req, res) => {
  try {
    const bookings = await Booking.getAll();
    res.json({ data: bookings });
  } catch (err) {
    res.status(500).json({ message: "Internal Error" });
  }
};

exports.updateBookingStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;
        await Booking.updateStatus(id, status);
        res.json({ message: "Status updated successfully" });
    } catch (err) {
        res.status(500).json({ message: "Update failed" });
    }
};
