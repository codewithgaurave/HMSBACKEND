const express = require('express');
const router = express.Router();
const {
  getAdminDashboardStats,
  getReportsSummary,
  getAuditLogs,
  getSuperAdminAnalytics
} = require('../controllers/reportController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router.get('/admin-dashboard', authorize('admin'), getAdminDashboardStats);
router.get('/summary', authorize('admin', 'superadmin'), getReportsSummary);
router.get('/audit-logs', authorize('admin', 'superadmin'), getAuditLogs);
router.get('/superadmin-analytics', authorize('superadmin'), getSuperAdminAnalytics);

module.exports = router;
