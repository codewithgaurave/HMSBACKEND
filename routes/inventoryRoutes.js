const express = require('express');
const router = express.Router();
const {
  getInventoryItems,
  getInventoryTransactions,
  createInventoryItem,
  updateInventoryItem,
  recordStockTransaction,
  deleteInventoryItem
} = require('../controllers/inventoryController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.get('/transactions', authorize('superadmin', 'admin'), getInventoryTransactions);
router.route('/')
  .get(authorize('superadmin', 'admin'), getInventoryItems)
  .post(authorize('superadmin', 'admin'), createInventoryItem);
router.post('/:id/transaction', authorize('superadmin', 'admin'), recordStockTransaction);
router.route('/:id')
  .patch(authorize('superadmin', 'admin'), updateInventoryItem)
  .delete(authorize('superadmin', 'admin'), deleteInventoryItem);

module.exports = router;
