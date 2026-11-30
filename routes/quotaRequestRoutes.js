const express = require('express');
const router = express.Router();
const {
  createQuotaRequest,
  getQuotaRequests,
  reviewQuotaRequest
} = require('../controllers/quotaRequestController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .post(authorize('admin'), createQuotaRequest)
  .get(authorize('superadmin', 'admin'), getQuotaRequests);

router.patch('/:id/review', authorize('superadmin'), reviewQuotaRequest);

module.exports = router;
