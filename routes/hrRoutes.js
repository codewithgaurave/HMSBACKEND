const express = require('express');
const router = express.Router();
const {
  getEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  getAttendance,
  recordAttendance,
  getLeaves,
  createLeave,
  reviewLeave,
  getPayroll,
  generatePayroll,
  updatePayroll
} = require('../controllers/hrController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin'), getEmployees).post(authorize('superadmin', 'admin'), createEmployee);
router.route('/attendance').get(authorize('superadmin', 'admin'), getAttendance).post(authorize('superadmin', 'admin'), recordAttendance);
router.route('/leaves').get(authorize('superadmin', 'admin'), getLeaves).post(authorize('superadmin', 'admin'), createLeave);
router.patch('/leaves/:id/review', authorize('superadmin', 'admin'), reviewLeave);
router.route('/payroll').get(authorize('superadmin', 'admin'), getPayroll);
router.post('/payroll/generate', authorize('superadmin', 'admin'), generatePayroll);
router.patch('/payroll/:id', authorize('superadmin', 'admin'), updatePayroll);
router.route('/:id').patch(authorize('superadmin', 'admin'), updateEmployee).delete(authorize('superadmin', 'admin'), deleteEmployee);

module.exports = router;
