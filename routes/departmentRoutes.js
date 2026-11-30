const express = require('express');
const router = express.Router();
const {
  getDepartments,
  getDepartmentById,
  createDepartment,
  updateDepartment,
  deleteDepartment
} = require('../controllers/departmentController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .get(getDepartments)
  .post(authorize('superadmin', 'admin'), createDepartment);

router
  .route('/:id')
  .get(getDepartmentById)
  .put(authorize('superadmin', 'admin'), updateDepartment)
  .delete(authorize('superadmin', 'admin'), deleteDepartment);

module.exports = router;
