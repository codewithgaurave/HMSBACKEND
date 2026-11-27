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

router.get('/summary', authorize('admin', 'doctor'), getDepartmentBedSummary);
router.get('/next-number', authorize('admin'), getNextBedNumber);
router.get('/admissions/active', authorize('admin', 'doctor'), getActiveAdmissions);

router
  .route('/')
  .get(authorize('admin', 'doctor'), getBeds)
  .post(authorize('admin'), createBed);

router
  .route('/:id')
  .put(authorize('admin'), updateBed)
  .delete(authorize('admin'), deleteBed);

router.patch('/:id/status', authorize('admin', 'doctor'), updateBedStatus);
router.post('/:id/check-in', authorize('admin', 'doctor'), checkInPatient);
router.post('/:id/transfer', authorize('admin', 'doctor'), transferPatient);
router.post('/:id/check-out', authorize('admin', 'doctor'), checkOutPatient);
router.get('/:id/history', authorize('admin', 'doctor'), getBedHistory);

module.exports = router;
