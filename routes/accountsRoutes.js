const express = require('express');
const router = express.Router();
const {
  getAccountEntries,
  createAccountEntry,
  updateAccountEntry,
  deleteAccountEntry
} = require('../controllers/accountsController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/')
  .get(authorize('superadmin', 'admin'), getAccountEntries)
  .post(authorize('superadmin', 'admin'), createAccountEntry);
router.route('/:id')
  .patch(authorize('superadmin', 'admin'), updateAccountEntry)
  .delete(authorize('superadmin', 'admin'), deleteAccountEntry);

module.exports = router;
