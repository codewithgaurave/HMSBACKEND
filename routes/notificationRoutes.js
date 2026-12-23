const express = require('express');
const router = express.Router();
const {
  getSentNotifications,
  getMyNotifications,
  sendNotification,
  markAsRead,
  markAllAsRead,
  registerFcmToken,
  removeFcmToken,
  deleteNotification
} = require('../controllers/notificationController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

// All logged-in panels can fetch their inbox, mark read, and manage their FCM push tokens
router.get('/my', getMyNotifications);
router.patch('/read-all', markAllAsRead);
router.patch('/:id/read', markAsRead);
router.post('/fcm-token', registerFcmToken);
router.delete('/fcm-token', removeFcmToken);

// Admin & SuperAdmin broadcast / direct notification center
router.get('/sent', authorize('superadmin', 'admin'), getSentNotifications);
router.route('/')
  .get(authorize('superadmin', 'admin'), getSentNotifications)
  .post(authorize('superadmin', 'admin'), sendNotification);
router.route('/:id')
  .delete(authorize('superadmin', 'admin'), deleteNotification);

module.exports = router;
