const express = require('express');
const router = express.Router();
const {
  getBeds,
  getDepartmentBedSummary,
  getNextBedNumber,
  createBed,
  updateBed,
  updateBedStatus,
  deleteBed,
  checkInPatient,
  transferPatient,
  getDischargeContext,
  checkOutPatient,
  getBedHistory,
  getActiveAdmissions
} = require('../controllers/bedController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router.get('/summary', authorize('superadmin', 'admin', 'doctor', 'staff'), getDepartmentBedSummary);
router.get('/next-number', authorize('superadmin', 'admin', 'staff'), getNextBedNumber);
router.get('/admissions/active', authorize('superadmin', 'admin', 'doctor', 'staff'), getActiveAdmissions);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'staff'), getBeds)
  .post(authorize('superadmin', 'admin', 'staff'), createBed);

router
  .route('/:id')
  .put(authorize('superadmin', 'admin', 'staff'), updateBed)
  .delete(authorize('superadmin', 'admin'), deleteBed);

router.patch('/:id/status', authorize('superadmin', 'admin', 'doctor', 'staff'), updateBedStatus);
router.post('/:id/check-in', authorize('superadmin', 'admin', 'doctor', 'staff'), checkInPatient);
router.post('/:id/transfer', authorize('superadmin', 'admin', 'doctor', 'staff'), transferPatient);
router.get('/:id/discharge-context', authorize('superadmin', 'admin', 'doctor', 'staff'), getDischargeContext);
router.post('/:id/check-out', authorize('superadmin', 'admin', 'doctor', 'staff'), checkOutPatient);
router.get('/:id/history', authorize('superadmin', 'admin', 'doctor', 'staff'), getBedHistory);

module.exports = router;
