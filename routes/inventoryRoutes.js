const express = require('express');
const router = express.Router();
const { getInventoryItems, createInventoryItem, updateInventoryItem, deleteInventoryItem } = require('../controllers/inventoryController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin'), getInventoryItems).post(authorize('superadmin', 'admin'), createInventoryItem);
router.route('/:id').patch(authorize('superadmin', 'admin'), updateInventoryItem).delete(authorize('superadmin', 'admin'), deleteInventoryItem);

module.exports = router;
