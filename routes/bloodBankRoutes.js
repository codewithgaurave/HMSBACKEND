const express = require('express');
const router = express.Router();
const { getBloodUnits, createBloodUnit, updateBloodUnit, deleteBloodUnit } = require('../controllers/bloodBankController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin', 'doctor', 'lab'), getBloodUnits).post(authorize('superadmin', 'admin', 'lab'), createBloodUnit);
router.route('/:id').patch(authorize('superadmin', 'admin', 'lab'), updateBloodUnit).delete(authorize('superadmin', 'admin'), deleteBloodUnit);

module.exports = router;
