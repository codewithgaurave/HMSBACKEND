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
  checkOutPatient,
  getBedHistory,
  getActiveAdmissions
} = require('../controllers/bedController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router.get('/summary', authorize('superadmin', 'admin', 'doctor'), getDepartmentBedSummary);
router.get('/next-number', authorize('superadmin', 'admin'), getNextBedNumber);
router.get('/admissions/active', authorize('superadmin', 'admin', 'doctor'), getActiveAdmissions);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor'), getBeds)
  .post(authorize('superadmin', 'admin'), createBed);

router
  .route('/:id')
  .put(authorize('superadmin', 'admin'), updateBed)
  .delete(authorize('superadmin', 'admin'), deleteBed);

router.patch('/:id/status', authorize('superadmin', 'admin', 'doctor'), updateBedStatus);
router.post('/:id/check-in', authorize('superadmin', 'admin', 'doctor'), checkInPatient);
router.post('/:id/transfer', authorize('superadmin', 'admin', 'doctor'), transferPatient);
router.post('/:id/check-out', authorize('superadmin', 'admin', 'doctor'), checkOutPatient);
router.get('/:id/history', authorize('superadmin', 'admin', 'doctor'), getBedHistory);

module.exports = router;
