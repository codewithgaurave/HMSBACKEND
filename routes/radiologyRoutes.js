const express = require('express');
const router = express.Router();
const {
  getRadiologyTests,
  createRadiologyTest,
  updateRadiologyTest,
  toggleRadiologyTest,
  deleteRadiologyTest,
  getRadiologyOrders,
  createRadiologyOrder,
  updateRadiologyOrder,
  uploadRadiologyReport,
  deleteRadiologyOrder
} = require('../controllers/radiologyController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { uploadRadiologyReport: uploadMiddleware } = require('../middleware/uploadMiddleware');

router.use(protect);

// Scan Price Catalog (Admin sets fixed scan fees; Doctor & Radiologist can read dropdown options)
router
  .route('/tests')
  .get(authorize('superadmin', 'admin', 'doctor', 'radiologist'), getRadiologyTests)
  .post(authorize('superadmin', 'admin'), createRadiologyTest);

router
  .route('/tests/:id')
  .put(authorize('superadmin', 'admin'), updateRadiologyTest)
  .delete(authorize('superadmin', 'admin'), deleteRadiologyTest);

router.patch('/tests/:id/toggle', authorize('superadmin', 'admin'), toggleRadiologyTest);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'radiologist', 'patient'), getRadiologyOrders)
  .post(authorize('superadmin', 'admin', 'doctor'), createRadiologyOrder);

router.post(
  '/:id/upload-report',
  authorize('superadmin', 'admin', 'radiologist'),
  uploadMiddleware.single('reportFile'),
  uploadRadiologyReport
);

router
  .route('/:id')
  .patch(authorize('superadmin', 'admin', 'doctor', 'radiologist'), updateRadiologyOrder)
  .delete(authorize('superadmin', 'admin'), deleteRadiologyOrder);

module.exports = router;
