const express = require('express');
const router = express.Router();
const {
  getHospitalSettings,
  updateHospitalSettings
} = require('../controllers/settingController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Public or authenticated reading of hospital settings
router.get('/', getHospitalSettings);

// Admin & SuperAdmin update of hospital configurations
router.put('/', protect, authorize('superadmin', 'admin'), updateHospitalSettings);

module.exports = router;
