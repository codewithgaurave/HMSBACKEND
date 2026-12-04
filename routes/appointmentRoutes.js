const express = require('express');
const router = express.Router();
const {
  bookAppointment,
  getAppointments,
  getAppointmentById,
  updateAppointmentStatus,
  updateAppointmentVitals,
  rescheduleAppointment,
  getAvailableSlots,
  deleteAppointment
} = require('../controllers/appointmentController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.use(protect);

router
  .route('/')
  .post(authorize('patient', 'superadmin', 'admin'), bookAppointment)
  .get(getAppointments);

router.get('/available-slots', getAvailableSlots);
router.get('/:id', getAppointmentById);
router.patch('/:id/status', updateAppointmentStatus);
router.patch('/:id/vitals', authorize('superadmin', 'admin', 'doctor'), updateAppointmentVitals);
router.put('/:id/reschedule', authorize('superadmin', 'admin', 'doctor'), rescheduleAppointment);
router.delete('/:id', authorize('superadmin', 'admin'), deleteAppointment);

module.exports = router;

