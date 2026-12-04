const express = require('express');
const router = express.Router();
const {
  getSurgeries,
  createSurgery,
  updateSurgery,
  deleteSurgery
} = require('../controllers/otController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'doctor', 'patient'), getSurgeries)
  .post(authorize('superadmin', 'admin', 'doctor'), createSurgery);

router
  .route('/:id')
  .patch(authorize('superadmin', 'admin', 'doctor'), updateSurgery)
  .delete(authorize('superadmin', 'admin'), deleteSurgery);

module.exports = router;
