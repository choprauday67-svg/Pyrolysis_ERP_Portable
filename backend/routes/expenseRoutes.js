const express = require('express');
const router = express.Router();
const { getExpenses, getExpense, createExpense, updateExpense, deleteExpense } = require('../controllers/expenseController');
const { protect, admin, authorize } = require('../middleware/auth');

router.route('/')
    .get(protect, authorize('Accountant'), getExpenses)
    .post(protect, authorize('Accountant'), createExpense);

router.route('/:id')
    .get(protect, authorize('Accountant'), getExpense)
    .put(protect, admin, updateExpense)
    .delete(protect, admin, deleteExpense);


module.exports = router;

