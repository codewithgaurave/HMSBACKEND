const express = require('express');
const router = express.Router();
const { getClaims, createClaim, updateClaim, deleteClaim } = require('../controllers/insuranceController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin', 'patient'), getClaims).post(authorize('superadmin', 'admin', 'patient'), createClaim);
router.route('/:id').patch(authorize('superadmin', 'admin'), updateClaim).delete(authorize('superadmin', 'admin'), deleteClaim);

module.exports = router;
