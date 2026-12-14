const express = require('express');
const router = express.Router();
const {
  getLabDashboardStats,
  getLabTests,
  getLabTestById,
  createLabTest,
  updateLabTest,
  toggleLabTestStatus,
  deleteLabTest,
  getEligibleLabSpecialists,
  createLabRequest,
  getLabRequests,
  getLabRequestById,
  updateRequestStatus,
  recordLabResult,
  reviewAndReleaseResult,
  getLabResult,
  downloadReportFile,
  deleteLabRequest
} = require('../controllers/labController');
const { protect, authorize, optionalProtect } = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware');

// ==================== TESTS CATALOG ==================== //
router.get('/tests', optionalProtect, getLabTests);
router.get('/tests/:id', getLabTestById);
router.post('/tests', protect, authorize('superadmin', 'admin', 'lab'), createLabTest);
router.put('/tests/:id', protect, authorize('superadmin', 'admin', 'lab'), updateLabTest);
router.patch('/tests/:id/toggle-status', protect, authorize('superadmin', 'admin', 'lab'), toggleLabTestStatus);
router.delete('/tests/:id', protect, authorize('superadmin', 'admin'), deleteLabTest);

// ==================== DASHBOARD STATS ==================== //
router.get('/dashboard-stats', protect, authorize('superadmin', 'admin', 'lab'), getLabDashboardStats);

// ==================== REQUESTS PIPELINE ==================== //
router.use(protect);
router.get('/specialists', getEligibleLabSpecialists);
router
  .route('/requests')
  .get(getLabRequests)
  .post(createLabRequest);

router.get('/requests/:id', getLabRequestById);
router.patch('/requests/:id/status', authorize('superadmin', 'admin', 'lab'), updateRequestStatus);
router.delete('/requests/:id', authorize('superadmin', 'admin'), deleteLabRequest);

// ==================== RESULTS, REVIEWS & REPORTS ==================== //
router.post('/results', authorize('superadmin', 'admin', 'lab'), upload.single('reportFile'), recordLabResult);
router.patch('/results/:requestId/review', authorize('superadmin', 'admin', 'lab'), reviewAndReleaseResult);
router.get('/results/:requestId', getLabResult);
router.get('/reports/:requestId/download', downloadReportFile);

module.exports = router;
