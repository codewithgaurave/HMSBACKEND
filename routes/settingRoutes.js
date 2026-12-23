const express = require('express');
const router = express.Router();
const {
  getHospitalSettings,
  updateHospitalSettings,
  getBranches,
  createBranch,
  updateBranch,
  deleteBranch
} = require('../controllers/settingController');
const { protect, authorize, optionalProtect } = require('../middleware/authMiddleware');

// Public or authenticated reading of hospital settings
router.get('/', optionalProtect, getHospitalSettings);

// Admin & SuperAdmin update of hospital configurations
router.put('/', protect, authorize('superadmin', 'admin'), updateHospitalSettings);
router.get('/branches', protect, authorize('superadmin', 'admin'), getBranches);
router.post('/branches', protect, authorize('superadmin', 'admin'), createBranch);
router.patch('/branches/:id', protect, authorize('superadmin', 'admin'), updateBranch);
router.delete('/branches/:id', protect, authorize('superadmin', 'admin'), deleteBranch);

module.exports = router;
