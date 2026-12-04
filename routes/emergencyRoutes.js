const express = require('express');
const router = express.Router();
const {
  getEmergencyCases,
  createEmergencyCase,
  updateEmergencyCase,
  deleteEmergencyCase
} = require('../controllers/emergencyController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor'), getEmergencyCases)
  .post(authorize('superadmin', 'admin', 'doctor'), createEmergencyCase);

router
  .route('/:id')
  .patch(authorize('superadmin', 'admin', 'doctor'), updateEmergencyCase)
  .delete(authorize('superadmin', 'admin'), deleteEmergencyCase);

module.exports = router;
