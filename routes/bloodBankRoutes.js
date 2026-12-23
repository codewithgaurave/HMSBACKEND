const express = require('express');
const router = express.Router();
const {
  getBloodUnits,
  getDonorHistory,
  createBloodUnit,
  updateBloodUnit,
  deleteBloodUnit
} = require('../controllers/bloodBankController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.get('/donors', authorize('superadmin', 'admin', 'lab'), getDonorHistory);
router.route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'lab', 'staff', 'patient'), getBloodUnits)
  .post(authorize('superadmin', 'admin', 'lab'), createBloodUnit);
router.route('/:id')
  .patch(authorize('superadmin', 'admin', 'lab', 'doctor'), updateBloodUnit)
  .delete(authorize('superadmin', 'admin'), deleteBloodUnit);

module.exports = router;
