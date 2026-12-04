const express = require('express');
const router = express.Router();
const { getNotifications, sendNotification, deleteNotification } = require('../controllers/notificationController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);
router.route('/').get(authorize('superadmin', 'admin'), getNotifications).post(authorize('superadmin', 'admin'), sendNotification);
router.route('/:id').delete(authorize('superadmin', 'admin'), deleteNotification);

module.exports = router;
