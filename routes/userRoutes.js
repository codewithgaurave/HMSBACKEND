const express = require('express');
const router = express.Router();
const {
  getUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
  toggleUserStatus,
  adminResetPassword,
  uploadUserAvatar,
  removeUserAvatar,
  updateUserProfile,
  blockAdmin,
  getAdminOverview
} = require('../controllers/userController');
const { protect, authorize } = require('../middleware/authMiddleware');
const { uploadAvatar } = require('../middleware/uploadMiddleware');

router.use(protect);

router.post('/avatar', uploadAvatar.single('avatar'), uploadUserAvatar);
router.delete('/avatar', removeUserAvatar);
router.put('/profile', updateUserProfile);

router.get('/:id/admin-stats', authorize('superadmin'), getAdminOverview);
router.patch('/:id/block', authorize('superadmin'), blockAdmin);

router
  .route('/')
  .get(authorize('superadmin', 'admin', 'nurse', 'staff'), getUsers)
  .post(authorize('superadmin', 'admin', 'staff'), createUser);

router
  .route('/:id')
  .get(getUserById)
  .put(authorize('superadmin', 'admin'), updateUser)
  .delete(authorize('superadmin', 'admin'), deleteUser);

router.patch('/:id/toggle-status', authorize('superadmin', 'admin'), toggleUserStatus);
router.patch('/:id/reset-password', authorize('superadmin', 'admin'), adminResetPassword);

module.exports = router;
