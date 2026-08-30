const express = require('express');
const router = express.Router();
const { getBatches, createBatch, getBatch, updateBatch, deleteBatch } = require('../controllers/batchController');
const { protect, admin, authorize } = require('../middleware/auth');

router.route('/')
    .get(protect, authorize('Production Employee'), getBatches)
    .post(protect, authorize('Production Employee'), createBatch);

router.route('/:id')
    .get(protect, authorize('Production Employee'), getBatch)
    .put(protect, authorize('Production Employee'), updateBatch)
    .delete(protect, admin, deleteBatch);


module.exports = router;

