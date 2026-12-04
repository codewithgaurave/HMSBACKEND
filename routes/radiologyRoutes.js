const express = require('express');
const router = express.Router();
const {
  getRadiologyOrders,
  createRadiologyOrder,
  updateRadiologyOrder,
  deleteRadiologyOrder
} = require('../controllers/radiologyController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'lab', 'patient'), getRadiologyOrders)
  .post(authorize('superadmin', 'admin', 'doctor'), createRadiologyOrder);

router
  .route('/:id')
  .patch(authorize('superadmin', 'admin', 'doctor', 'lab'), updateRadiologyOrder)
  .delete(authorize('superadmin', 'admin'), deleteRadiologyOrder);

module.exports = router;
